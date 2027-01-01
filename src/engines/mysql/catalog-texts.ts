// The types, the defaults and the expressions of `information_schema`, written the same way for MySQL
// and MariaDB, and as SQL reads them.
import type { Dialect, Value } from "../../core/index.ts"
import { type Token, tokenize } from "../../sql/tokenizer.ts"
import { quoteLiteral } from "./literal.ts"
import { classOf } from "./type-numbers.ts"

/** The server that a catalog is read from. Both have the same tables, but not the same texts. */
export interface CatalogSource {
  readonly dialect: Dialect
  readonly isMariaDb: boolean
}

/**
 * The type of a column as SQL writes it. The digits that only say how wide a number is shown are left
 * out, as MySQL does since 8.0.19, but for those that `ZEROFILL` fills.
 */
export function typeNameOf(columnType: string): string {
  if (/^tinyint\(1\)$/i.test(columnType)) {
    return "boolean"
  }
  return /\bzerofill\b/i.test(columnType)
    ? columnType
    : columnType.replace(/^((?:tiny|small|medium|big)?int|year)\(\d+\)/i, "$1")
}

/**
 * The type to give to `declareColumn`. The servers write `?` for each character of a label that takes
 * four bytes, such as an emoji. Nothing tells it from a real one, so these labels are not offered.
 */
export function declarationOf(columnType: string): string {
  const kind = /^(enum|set)\(/i.exec(columnType)?.[1]
  return kind !== undefined && columnType.includes("?") ? kind : columnType
}

/** The column that a check of MariaDB makes a JSON one, or null for any other check. */
export function jsonColumnOf(clause: string): string | null {
  const name = /^json_valid\(`((?:[^`]|``)+)`\)$/i.exec(clause)?.[1]
  return name === undefined ? null : name.replaceAll("``", "`")
}

/**
 * The SQL of the default of a column, or null when it has none.
 *
 * @param text `COLUMN_DEFAULT`, where MySQL has the value and MariaDB its SQL.
 * @param extra `EXTRA`, where MySQL says that the default is an expression.
 */
export function defaultOf(
  text: Value,
  extra: string,
  typeOid: number,
  source: CatalogSource,
): string | null {
  // MariaDB says so for a column that can be NULL and has no default.
  if (text === null || (source.isMariaDb && text === "NULL")) {
    return null
  }
  const now = /^current_timestamp(?:\((\d*)\))?$/i.exec(text)
  const type = classOf(typeOid)
  if (now !== null && (type === "date" || source.isMariaDb)) {
    const digits = now[1] ?? ""
    return digits === "" ? "CURRENT_TIMESTAMP" : `CURRENT_TIMESTAMP(${digits})`
  }
  if (source.isMariaDb) {
    return text
  }
  if (/\bDEFAULT_GENERATED\b/i.test(extra)) {
    return expressionOf(text, source)
  }
  switch (type) {
    case "boolean":
    case "integer":
    case "decimal":
    case "float":
    case "double":
    case "bit":
      return text
    case "bytes":
      return /^0x[\da-f]*$/i.test(text) ? `x'${text.slice(2)}'` : quoteLiteral(text)
    default:
      // On one line, as MariaDB writes it.
      return quoteLiteral(text).replaceAll("\n", "\\n")
  }
}

/** An expression of `information_schema` as `SHOW CREATE TABLE` writes it, without what MySQL adds. */
export function expressionOf(text: string, { dialect, isMariaDb }: CatalogSource): string {
  if (isMariaDb) {
    return text
  }
  const sql = decoded(unescaped(text))
  // Each string has its character set before it, which is that of our sessions.
  const tokens = tokenize(sql, dialect)
  return tokens
    .filter(
      ({ text: word }, index) =>
        word.toLowerCase() !== "_utf8mb4" || tokens[index + 1]?.kind !== "string",
    )
    .map((token) => token.text)
    .join("")
}

/** The condition of a check as SQL, such as `CHECK (total >= 0)`. */
export function checkOf(clause: string, source: CatalogSource): string {
  return `CHECK (${withoutParentheses(expressionOf(clause, source), source.dialect)})`
}

const escapes: ReadonlyMap<string, string> = new Map([
  ["n", "\n"],
  ["r", "\r"],
  ["t", "\t"],
  ["0", "\0"],
])

/** MySQL escapes the whole text of an expression: `'a'` is `\'a\'`. */
function unescaped(text: string): string {
  // Each quote then has an odd count of backslashes before it. Otherwise it is SQL already.
  return /(?:^|[^\\])(?:\\\\)*'/.test(text)
    ? text
    : text.replace(/\\([\s\S])/g, (_, character: string) => escapes.get(character) ?? character)
}

/** MySQL gives each byte of an expression as a character, so `é` is `Ã©`. */
function decoded(text: string): string {
  if (!/[\u0080-\u00ff]/.test(text) || /[\u0100-\uffff]/.test(text)) {
    return text
  }
  const bytes = Buffer.from(text, "latin1")
  const read = bytes.toString("utf8")
  return Buffer.from(read, "utf8").equals(bytes) ? read : text
}

/** Removes the parentheses that are around a whole expression. */
function withoutParentheses(sql: string, dialect: Dialect): string {
  const tokens: readonly Token[] = tokenize(sql, dialect)
  let depth = 0
  for (const [index, { text }] of tokens.entries()) {
    depth += text === "(" ? 1 : text === ")" ? -1 : 0
    if (depth === 0 && index < tokens.length - 1) {
      return sql
    }
  }
  return sql.startsWith("(") ? withoutParentheses(sql.slice(1, -1), dialect) : sql
}
