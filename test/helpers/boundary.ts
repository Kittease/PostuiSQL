// What the code that serves every engine must not know of one of them: "Where the boundary is" in
// docs/spec.md. test/boundary.test.ts applies it to the sources.
import { posix } from "node:path"
import { type Node, type SourceFile, SyntaxKind } from "typescript/ast"
import {
  isArrayLiteralExpression,
  isBinaryExpression,
  isCallExpression,
  isCaseClause,
  isIdentifier,
  isNewExpression,
  isNumericLiteral,
  isObjectBindingPattern,
  isPropertyAccessExpression,
  isPropertyAssignment,
  isRegularExpressionLiteral,
  isStringLiteralLikeNode,
  isSwitchStatement,
  isTemplateHead,
  isTemplateMiddle,
  isTemplateTail,
  isVariableDeclaration,
} from "typescript/ast/is"
import { API } from "typescript/sync"

/** The folders that serve every engine. */
export const sharedFolders = ["src/ui", "src/cli", "src/sql", "src/db", "src/io"] as const

/** Whether a file is a test or helps the tests: those are about an engine, and can name it. */
export const isTestFile = (path: string) => /(?:\.test|(?:^|\/)testing)\.ts$/.test(path)

/** The engines, and what only PostgreSQL has: its programs, its variables and its catalog. */
const engineNames = [
  /\bpg_\w*|\bPG[A-Z]{3,}\b/,
  /postgres(?:ql)?|mysql|mariadb|sqlite|libpq|pgpass|\bpsql\b/i,
]

/** Five digits and capitals with at least one digit. */
const sqlState = /^(?=[A-Z]*\d)[0-9A-Z]{5}$/

/** The error codes of Node, such as `EPIPE`. */
const systemCode = /^E[A-Z]+$/

/** The questions to a `TypeRegistry` that take the number of a type. */
const typeQuestions = new Set(["codec", "operators", "isOrdered", "labels", "output", "elementOid"])

/** The calls that compare what they are given. */
const comparingCalls = new Set(["has", "get", "includes", "indexOf", "test"])

/** From `char(n)`, 1042, on. Those below are also usual numbers, and only refused beside an `oid`. */
const isUnusual = (oid: number) => oid >= 1042

const comparisons: ReadonlySet<SyntaxKind> = new Set([
  SyntaxKind.EqualsEqualsToken,
  SyntaxKind.EqualsEqualsEqualsToken,
  SyntaxKind.ExclamationEqualsToken,
  SyntaxKind.ExclamationEqualsEqualsToken,
  SyntaxKind.LessThanToken,
  SyntaxKind.LessThanEqualsToken,
  SyntaxKind.GreaterThanToken,
  SyntaxKind.GreaterThanEqualsToken,
])

/** The last name of `a`, `this.a`, `b.a` or `b?.a`, or an empty text. */
function lastName(node: Node | undefined): string {
  if (node === undefined) {
    return ""
  }
  return isIdentifier(node) ? node.text : isPropertyAccessExpression(node) ? node.name.text : ""
}

const isOid = (node: Node | undefined) => /^oid$|Oid$/.test(lastName(node))
const isCode = (node: Node | undefined) =>
  node !== undefined && isPropertyAccessExpression(node) && node.name.text === "code"

/** A number other than 0, which means "computed" in every engine. */
const isNumber = (node: Node | undefined): boolean =>
  node !== undefined && isNumericLiteral(node) && Number(node.text) !== 0

/** Whether a list starts with a number, or with an entry whose key is one. */
function startsWithNumber(node: Node | undefined): boolean {
  if (node === undefined || !isArrayLiteralExpression(node)) {
    return false
  }
  const [first] = node.elements
  return isNumber(first) || startsWithNumber(first)
}

/** The text of a string, of a part of a template or of a regular expression, or null. */
function textOf(node: Node): string | null {
  return isStringLiteralLikeNode(node) ||
    isTemplateHead(node) ||
    isTemplateMiddle(node) ||
    isTemplateTail(node) ||
    isRegularExpressionLiteral(node)
    ? node.text
    : null
}

/** Why a file of `folder` cannot import another one of ours, or null when it can. */
function importProblem(from: string, target: string): string | null {
  const path = posix.join(posix.dirname(from), target)
  if (isTestFile(path) || path.startsWith("src/core/fakes/")) {
    return `imports ${path}, which is for the tests`
  }
  const reachesEngine =
    path.startsWith("src/pg/") ||
    path.startsWith("src/engines/") ||
    /^src\/generated\/(?:engines|drivers)\.ts$/.test(path)
  const asksRegistry = path === "src/engines/index.ts" && /^src\/(?:ui|cli)\//.test(from)
  return reachesEngine && !asksRegistry ? `imports ${path}` : null
}

/** What a node says of a type by its number, or null. */
function typeNumberProblem(node: Node, builtins: ReadonlySet<number>): string | null {
  const problem = "knows the number of a type"
  if (isNumericLiteral(node)) {
    const value = Number(node.text)
    return isUnusual(value) && builtins.has(value) ? problem : null
  }
  let found = false
  if (isNewExpression(node)) {
    found = /^(?:Set|Map)$/.test(lastName(node.expression)) && startsWithNumber(node.arguments?.[0])
  } else if (isBinaryExpression(node)) {
    const { left, right, operatorToken } = node
    found =
      comparisons.has(operatorToken.kind) &&
      ((isOid(left) && isNumber(right)) || (isNumber(left) && isOid(right)))
  } else if (isPropertyAssignment(node) || isVariableDeclaration(node)) {
    found = isOid(node.name) && isNumber(node.initializer)
  } else if (isSwitchStatement(node)) {
    found =
      isOid(node.expression) &&
      node.caseBlock.clauses.some((clause) => isCaseClause(clause) && isNumber(clause.expression))
  } else if (isCallExpression(node)) {
    const [first] = node.arguments
    const list = isPropertyAccessExpression(node.expression)
      ? node.expression.expression
      : undefined
    found =
      (typeQuestions.has(lastName(node.expression)) && isNumber(first)) ||
      (startsWithNumber(list) && isOid(first))
  }
  return found ? problem : null
}

/** What a node makes of the code of an error, or null. To show one is fine. */
function errorCodeProblem(node: Node): string | null {
  const text = textOf(node)
  if (text !== null && sqlState.test(text)) {
    return "has a SQLSTATE"
  }
  let found = false
  if (isBinaryExpression(node)) {
    const { left, right, operatorToken } = node
    const other = isCode(left) ? right : isCode(right) ? left : undefined
    found =
      other !== undefined &&
      comparisons.has(operatorToken.kind) &&
      !systemCode.test(textOf(other) ?? "")
  } else if (isSwitchStatement(node)) {
    found = isCode(node.expression)
  } else if (isObjectBindingPattern(node)) {
    found = node.elements.some((one) => lastName(one.propertyName ?? one.name) === "code")
  } else if (isCallExpression(node) && isPropertyAccessExpression(node.expression)) {
    const { expression, name } = node.expression
    found = isCode(expression) || (comparingCalls.has(name.text) && node.arguments.some(isCode))
  }
  return found ? "reads the code of an error" : null
}

/** Finds what the shared code must not know. The process does not end before it is closed. */
export class BoundaryReader {
  private readonly api = new API()
  private readonly builtins: ReadonlySet<number>

  /** @param builtins the numbers of the types of PostgreSQL. */
  constructor(builtins: ReadonlySet<number>) {
    this.builtins = builtins
  }

  close(): void {
    this.api.close()
  }

  /**
   * The problems of a file, each with its line and the start of its code. Comments can say anything.
   *
   * @param path from the root, with `/`.
   * @param allowed the phrases that can name an engine.
   */
  read(path: string, text: string, allowed: readonly string[] = []): string[] {
    const file = this.api.createSourceFile("/file.ts", text)
    try {
      const problems: string[] = []
      this.visit(file.sourceFile, file.sourceFile, path, allowed, problems)
      return problems
    } finally {
      file.dispose()
    }
  }

  private visit(
    node: Node,
    source: SourceFile,
    path: string,
    allowed: readonly string[],
    problems: string[],
  ): void {
    const text = textOf(node)
    const isPath = text !== null && /^\.\.?\/.*\.ts$/.test(text)
    const found = [
      isPath ? importProblem(path, text) : nameProblem(node, allowed),
      errorCodeProblem(node),
      typeNumberProblem(node, this.builtins),
    ]
    for (const problem of found) {
      if (problem !== null) {
        const start = node.getStart(source)
        const line = source.text.slice(0, start).split("\n").length
        const code = node.getText(source).replace(/\s+/g, " ").slice(0, 60)
        problems.push(`${path}:${line} ${problem}: ${code}`)
      }
    }
    node.forEachChild((child) => {
      this.visit(child, source, path, allowed, problems)
    })
  }
}

/** The name of an engine in the text or the name that a node is, outside of the allowed phrases. */
function nameProblem(node: Node, allowed: readonly string[]): string | null {
  const text = isIdentifier(node) ? node.text : textOf(node)
  if (text === null) {
    return null
  }
  const rest = allowed.reduce((left, phrase) => left.replaceAll(phrase, ""), text)
  const name = engineNames.map((names) => names.exec(rest)?.[0]).find((one) => one !== undefined)
  return name === undefined ? null : `names ${name}`
}
