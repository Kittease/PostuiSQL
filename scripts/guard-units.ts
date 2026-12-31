// Cuts what PostgreSQL users rely on into units with a name and a text: the tests, the snapshots,
// the keys, the commands and the messages. `npm run guard:tests` compares those of two versions.
import { createHash } from "node:crypto"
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

/** Reads the units of TypeScript files. The process does not end before it is closed. */
export class TestReader {
  private readonly api = new API()

  close(): void {
    this.api.close()
  }

  /**
   * The units of a file of tests: each test, what is around it, and the helpers. The imports are left
   * out, because they change when code moves.
   */
  unitsOf(text: string): Unit[] {
    const file = this.api.createSourceFile("/file.test.ts", text)
    try {
      return unitsIn(file.sourceFile, file.sourceFile.statements, [])
    } finally {
      file.dispose()
    }
  }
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

/**
 * What a version no longer has as it was in the version before. What was added is not told. Tests
 * and snapshots may move to a new file.
 */
export function compareTrees(before: Tree, now: Tree, reader: TestReader): Finding[] {
  const unitsOf = (tree: Tree, path: string) =>
    isDocument(path)
      ? linesOf(tree.read(path))
      : isSnapshot(path)
        ? snapshotsOf(tree.read(path))
        : reader.unitsOf(tree.read(path))
  const known = new Set(before.paths)
  const present = new Set(now.paths)
  const guarded = (path: string) => isTest(path) || isSnapshot(path) || isDocument(path)
  const gone = before.paths.filter((path) => guarded(path) && !present.has(path))
  /** The units of the new files, only needed when a file is gone. */
  const moved = group(
    gone.length === 0
      ? []
      : now.paths
          .filter((path) => guarded(path) && !known.has(path))
          .flatMap((path) => unitsOf(now, path)),
  )
  const findings: Finding[] = []
  for (const path of before.paths) {
    if (!guarded(path) || (present.has(path) && before.read(path) === now.read(path))) {
      continue
    }
    const units = present.has(path) ? group(unitsOf(now, path)) : moved
    for (const [name, texts] of group(unitsOf(before, path))) {
      const left = [...(units.get(name) ?? [])]
      // First those that stayed the same: the others are compared with what is left.
      const changed = texts.filter((text) => {
        const at = left.indexOf(text)
        if (at >= 0) {
          left.splice(at, 1)
        }
        return at < 0
      })
      for (const [index] of changed.entries()) {
        const text = left[index]
        const place = index === 0 ? "" : ` (${index + 1})`
        findings.push({
          name: `${path}${separator}${name}${place}`,
          now: text === undefined ? "removed" : hashOf(text),
        })
      }
    }
  }
  return findings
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
