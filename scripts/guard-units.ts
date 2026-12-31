// Cuts what PostgreSQL users rely on into units with a name and a text: the tests, the snapshots,
// the keys, the commands and the messages. `npm run guard:tests` compares those of two versions.
import { createHash } from "node:crypto"
import { posix } from "node:path"
import type { CallExpression, SourceFile, Statement } from "typescript/ast"
import {
  isArrowFunction,
  isAwaitExpression,
  isBlock,
  isCallExpression,
  isExpressionStatement,
  isForOfStatement,
  isForStatement,
  isFunctionDeclaration,
  isFunctionExpression,
  isIdentifier,
  isIfStatement,
  isImportDeclaration,
  isNamedImports,
  isPropertyAccessExpression,
  isStringLiteralLikeNode,
  isVariableStatement,
} from "typescript/ast/is"
import { API } from "typescript/sync"

/** The files of a version. */
export interface Tree {
  /** Their paths from the root, with `/`. */
  readonly paths: readonly string[]
  /** The text of one of them. */
  readonly read: (path: string) => string
}

/** A test, a snapshot, a key: something that must stay as it is. */
export interface Unit {
  /** Where it is, such as `src/a.test.ts › the grid › scrolls`. */
  readonly name: string
  readonly text: string
}

/** What a name at the top of a file stands for. */
interface Origin {
  /** The name it has where it comes from: `default`, `*` for all of a module, or its own. */
  readonly name: string
  /** A package, `.` for any module of ours, or `` for the file itself. */
  readonly from: string
}

/** What a file of tests holds. */
export interface TestFile {
  readonly units: readonly Unit[]
  /** What its imports and its declarations name. */
  readonly origins: ReadonlyMap<string, Origin>
}

/** A unit that is not the one it was. */
export interface Finding {
  readonly name: string
  /** What identifies the new text, or `removed`. An approval is for this text and no other. */
  readonly now: string
}

/** A finding that was accepted, and why. */
export interface Approval extends Finding {
  readonly reason: string
}

const separator = " › "
const longestName = 100

/** The start of a text in one line, to name it. */
function shorten(text: string): string {
  const line = text.replace(/\s+/g, " ").trim()
  // Two long texts can start the same way.
  return line.length <= longestName ? line : `${line.slice(0, longestName)}… (${hashOf(text)})`
}

function hashOf(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 12)
}

/** Reads files of tests. The process does not end before it is closed. */
export class TestReader {
  private readonly api = new API()

  close(): void {
    this.api.close()
  }

  /**
   * The units of a file of tests: each test, what is around it, and the helpers. The imports are not
   * units, because their paths change when code moves: `origins` has what they name.
   */
  read(text: string): TestFile {
    const file = this.api.createSourceFile("/file.test.ts", text)
    try {
      const { statements } = file.sourceFile
      return { units: unitsIn(file.sourceFile, statements, []), origins: originsIn(statements) }
    } finally {
      file.dispose()
    }
  }
}

/** What the names at the top of a file stand for. */
function originsIn(statements: readonly Statement[]): Map<string, Origin> {
  const origins = new Map<string, Origin>()
  for (const statement of statements) {
    if (isFunctionDeclaration(statement) && statement.name !== undefined) {
      origins.set(statement.name.text, { name: statement.name.text, from: "" })
    }
    if (isVariableStatement(statement)) {
      for (const { name } of statement.declarationList.declarations) {
        if (isIdentifier(name)) {
          origins.set(name.text, { name: name.text, from: "" })
        }
      }
    }
    if (!isImportDeclaration(statement) || !isStringLiteralLikeNode(statement.moduleSpecifier)) {
      continue
    }
    const path = statement.moduleSpecifier.text
    const from = path.startsWith(".") ? "." : path
    const { name, namedBindings } = statement.importClause ?? {}
    if (name !== undefined) {
      origins.set(name.text, { name: "default", from })
    }
    if (namedBindings === undefined) {
      continue
    }
    if (isNamedImports(namedBindings)) {
      for (const { name: local, propertyName } of namedBindings.elements) {
        origins.set(local.text, { name: (propertyName ?? local).text, from })
      }
    } else {
      origins.set(namedBindings.name.text, { name: "*", from })
    }
  }
  return origins
}

/** The call of a statement such as `test("title", ...)`, or null for another statement. */
function testCall(statement: Statement): { call: CallExpression; isGroup: boolean } | null {
  if (!isExpressionStatement(statement)) {
    return null
  }
  const { expression } = statement
  const call = isAwaitExpression(expression) ? expression.expression : expression
  if (!isCallExpression(call)) {
    return null
  }
  // `test.skip` is a test too.
  const callee = isPropertyAccessExpression(call.expression)
    ? call.expression.expression
    : call.expression
  if (!isIdentifier(callee) || !/^(describe|suite|test|it)$/.test(callee.text)) {
    return null
  }
  return { call, isGroup: /^(describe|suite)$/.test(callee.text) }
}

/** The statements that a loop, a condition or a group of tests holds, or null for the others. */
function innerStatements(statement: Statement): readonly Statement[] | null {
  if (isForOfStatement(statement) || isForStatement(statement)) {
    return isBlock(statement.statement) ? statement.statement.statements : null
  }
  if (isIfStatement(statement)) {
    return isBlock(statement.thenStatement) && statement.elseStatement === undefined
      ? statement.thenStatement.statements
      : null
  }
  if (isBlock(statement)) {
    return statement.statements
  }
  const found = testCall(statement)
  const body = found?.isGroup === true ? found.call.arguments.at(-1) : undefined
  return body !== undefined &&
    (isArrowFunction(body) || isFunctionExpression(body)) &&
    body.body !== undefined &&
    isBlock(body.body)
    ? body.body.statements
    : null
}

function hasTests(statement: Statement): boolean {
  return testCall(statement) !== null || (innerStatements(statement)?.some(hasTests) ?? false)
}

/** The title of a test, or the start of what declares something else. */
function nameOf(file: SourceFile, statement: Statement): string {
  const found = testCall(statement)
  if (found !== null) {
    const [title] = found.call.arguments
    if (title === undefined) {
      return shorten(statement.getText(file))
    }
    return isStringLiteralLikeNode(title) ? title.text : title.getText(file)
  }
  if (isFunctionDeclaration(statement)) {
    return `function ${statement.name?.text ?? ""}`
  }
  if (isVariableStatement(statement)) {
    const names = statement.declarationList.declarations.map(({ name }) => name.getText(file))
    return shorten(`const ${names.join(", ")}`)
  }
  return shorten(statement.getText(file))
}

function unitsIn(
  file: SourceFile,
  statements: readonly Statement[],
  path: readonly string[],
): Unit[] {
  return statements.flatMap((statement) => {
    if (isImportDeclaration(statement)) {
      return []
    }
    const text = statement.getText(file)
    const inner = innerStatements(statement)
    const [first] = inner ?? []
    const last = inner?.at(-1)
    if (inner === null || first === undefined || last === undefined || !hasTests(statement)) {
      return [{ name: [...path, nameOf(file, statement)].join(separator), text }]
    }
    // What is around the tests decides too: the cases of a loop, a condition, an option that skips.
    const start = statement.getStart(file)
    const before = text.slice(0, first.getStart(file) - start).trimEnd()
    const around = `${before} … ${text.slice(last.end - start).trimStart()}`
    const name = testCall(statement) === null ? shorten(around) : nameOf(file, statement)
    // The tests of a loop have titles of their own, but a condition can stop all those it holds.
    const inside = isForOfStatement(statement) || isForStatement(statement) ? path : [...path, name]
    return [
      { name: [...path, name].join(separator), text: around },
      ...unitsIn(file, inner, inside),
    ]
  })
}

/** The units of a file of snapshots, written by Node: one for each screen or text. */
export function snapshotsOf(text: string): Unit[] {
  const entries = text.matchAll(/^exports\[`((?:[^`\\]|\\.)*)`\] = `((?:[^`\\]|\\.)*)`;$/gm)
  return [...entries].map(([, name = "", snapshot = ""]) => ({ name, text: snapshot }))
}

/**
 * The units of a document that is generated from the actions or the commands: its lines, below their
 * heading. A key has the name of its action, so that another key for it is a change.
 */
export function linesOf(markdown: string): Unit[] {
  let heading = ""
  return markdown.split("\n").flatMap((line) => {
    if (/^#+ /.test(line)) {
      heading = line.replace(/^#+ /, "")
      return [{ name: heading, text: line }]
    }
    if (line.trim() === "" || /^\| (Keys|Command|---) \|/.test(line)) {
      return []
    }
    const cells = line.split(/(?<!\\)\|/).map((cell) => cell.trim())
    const [, first = "", second = ""] = cells
    // `| keys | id | text |`, `| command | text |` and `- what: text`.
    const name =
      cells.length === 5
        ? second
        : cells.length === 4
          ? first
          : (/^- (.+?): /.exec(line)?.[1] ?? shorten(line))
    return [{ name: `${heading}${separator}${name}`, text: line }]
  })
}

const isTest = (path: string) =>
  /^(src|test)\/.*\.test\.ts$/.test(path) || /^test\/programs\/(ui|config)\/[^/]+\.ts$/.test(path)
const isSnapshot = (path: string) => /^(src|test)\/.*\.snapshot$/.test(path)
const isDocument = (path: string) => path === "docs/keys.md" || path === "docs/cli.md"

/** How a file of tests is run. One that moves must still be run the same way. */
const runOf = (path: string) =>
  path.startsWith("test/programs/")
    ? posix.dirname(path)
    : path.endsWith(".int.test.ts")
      ? "integration"
      : "unit"

/** The units by their name. Those with the same one are in the order of the file. */
function group(units: readonly Unit[]): Map<string, string[]> {
  const groups = new Map<string, string[]>()
  for (const { name, text } of units) {
    const texts = groups.get(name)
    if (texts === undefined) {
      groups.set(name, [text])
    } else {
      texts.push(text)
    }
  }
  return groups
}

/** A text where `new URL("../a", import.meta.url)` has the path from the root, as `path` reads it. */
function resolved(text: string, path: string): string {
  return text.replace(
    /new URL\(\s*"(\.[^"]*)",\s*import\.meta\.url,?\s*\)/g,
    (_, target: string) => `new URL("/${posix.join(posix.dirname(path), target)}")`,
  )
}

/** The units of `before` that `now` does not have as they were, with the name of the old file. */
function changesOf(
  before: { readonly path: string; readonly units: readonly Unit[] },
  now: { readonly path: string; readonly units: readonly Unit[] },
): Finding[] {
  const present = group(now.units)
  return [...group(before.units)].flatMap(([name, texts]) => {
    const left = [...(present.get(name) ?? [])]
    const take = (isSame: (text: string) => boolean) => {
      const at = left.findIndex(isSame)
      if (at >= 0) {
        left.splice(at, 1)
      }
      return at >= 0
    }
    // First those that stayed the same: the others are compared with what is left.
    const changed = texts
      .filter((text) => !take((other) => other === text))
      .filter((text) => {
        const target = resolved(text, before.path)
        return !take((other) => resolved(other, now.path) === target)
      })
    return changed.map((_, index) => {
      const text = left[index]
      const place = index === 0 ? "" : ` (${index + 1})`
      return {
        name: `${before.path}${separator}${name}${place}`,
        now: text === undefined ? "removed" : hashOf(text),
      }
    })
  })
}

/** The names that a file of tests imported, and that now stand for something else. */
function importsChanged(path: string, before: TestFile, now: TestFile): Finding[] {
  return [...before.origins].flatMap(([local, { name, from }]) => {
    const other = now.origins.get(local)
    // An import that is gone is not told: what used it cannot be the same.
    if (from === "" || other === undefined) {
      return []
    }
    // The path of a module of ours does not count.
    const isSame = other.name === name && (other.from === from || other.from === ".")
    return isSame
      ? []
      : [
          {
            name: `${path}${separator}import ${local}`,
            now: hashOf(`${other.name} from ${other.from}`),
          },
        ]
  })
}

/**
 * Where the files of tests that are gone moved: each to one new file that is run the same way, and
 * no two to the same. The pairs with the most units in common come first.
 */
function placesOf(
  gone: ReadonlyMap<string, TestFile>,
  added: ReadonlyMap<string, TestFile>,
): Map<string, string> {
  const pairs = [...gone].flatMap(([from, old]) =>
    [...added]
      .filter(([to]) => runOf(from) === runOf(to))
      .map(([to, file]) => {
        const lost = changesOf({ path: from, units: old.units }, { path: to, units: file.units })
        const sameName = posix.basename(from) === posix.basename(to)
        return { from, to, common: old.units.length - lost.length, sameName }
      })
      .filter(({ common }) => common > 0),
  )
  pairs.sort(
    (one, other) => other.common - one.common || Number(other.sameName) - Number(one.sameName),
  )
  const places = new Map<string, string>()
  const taken = new Set<string>()
  for (const { from, to } of pairs) {
    if (!places.has(from) && !taken.has(to)) {
      places.set(from, to)
      taken.add(to)
    }
  }
  return places
}

/**
 * What a version no longer has as it was in the version before. What was added is not told. A file
 * of tests may move, as a whole and with its snapshots, and import from other paths.
 */
export function compareTrees(before: Tree, now: Tree, reader: TestReader): Finding[] {
  const known = new Set(before.paths)
  const present = new Set(now.paths)
  const gone = before.paths.filter((path) => isTest(path) && !present.has(path))
  const added =
    gone.length === 0 ? [] : now.paths.filter((path) => isTest(path) && !known.has(path))
  const filesOf = (tree: Tree, paths: readonly string[]) =>
    new Map(paths.map((path) => [path, reader.read(tree.read(path))]))
  const places = placesOf(filesOf(before, gone), filesOf(now, added))

  /** Where a file is now, or undefined. Snapshots are only read next to their tests. */
  const placeOf = (path: string): string | undefined => {
    const tests = isSnapshot(path) ? path.slice(0, -".snapshot".length) : path
    const place = present.has(tests) || !isTest(tests) ? tests : places.get(tests)
    const file = place === undefined ? undefined : `${place}${path.slice(tests.length)}`
    return file !== undefined && present.has(file) ? file : undefined
  }

  return before.paths.flatMap((path) => {
    if (!isTest(path) && !isSnapshot(path) && !isDocument(path)) {
      return []
    }
    const place = placeOf(path)
    const old = before.read(path)
    const text = place === undefined ? "" : now.read(place)
    if (old === text) {
      return []
    }
    const to = place ?? path
    if (isTest(path)) {
      const [one, other] = [reader.read(old), reader.read(text)]
      return [
        ...importsChanged(path, one, other),
        ...changesOf({ path, units: one.units }, { path: to, units: other.units }),
      ]
    }
    const unitsOf = isSnapshot(path) ? snapshotsOf : linesOf
    return changesOf({ path, units: unitsOf(old) }, { path: to, units: unitsOf(text) })
  })
}

/** Sorts findings into those nobody approved, and tells which approvals no longer serve. */
export function judge(
  findings: readonly Finding[],
  approvals: readonly Approval[],
): { refused: Finding[]; unused: Approval[] } {
  const same = (one: Finding, other: Finding) => one.name === other.name && one.now === other.now
  return {
    refused: findings.filter((finding) => !approvals.some((approval) => same(finding, approval))),
    unused: approvals.filter((approval) => !findings.some((finding) => same(finding, approval))),
  }
}

/** Reads the list of approvals. Throws when one has no reason. */
export function readApprovals(text: string): Approval[] {
  const { approved }: { approved: Approval[] } = JSON.parse(text)
  for (const { name, now, reason } of approved) {
    if (typeof name !== "string" || typeof now !== "string") {
      throw new Error("An approved change needs a name and what it is now.")
    }
    if (typeof reason !== "string" || reason.trim() === "") {
      throw new Error(`The approved change of "${name}" has no reason.`)
    }
  }
  return approved
}
