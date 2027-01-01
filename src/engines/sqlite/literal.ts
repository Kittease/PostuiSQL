// How SQLite writes a value inside a statement.
import type { Value } from "../../core/index.ts"
import { classOf } from "./values.ts"

function quoted(text: string): string {
  return `'${text.replaceAll("'", "''")}'`
}

/** Writes text. SQLite stops reading a statement at a NUL, so this character has to be computed. */
function textLiteral(text: string): string {
  return text.includes("\0")
    ? `(${text.split("\0").map(quoted).join(" || char(0) || ")})`
    : quoted(text)
}

/**
 * `Dialect.literal` of SQLite, the same for every use: the value that is bound for the same text and
 * the same type. Quotes matter here: `1 = '1'` is false between two values that no column gives a
 * type to.
 */
export function literal(value: Value, typeOid: number): string {
  if (value === null) {
    return "NULL"
  }
  switch (classOf(value, typeOid)) {
    case "integer":
      return value
    case "real":
      // SQLite has no word for it. A number that is too large is infinite.
      return value.endsWith("Infinity")
        ? value.replace("Infinity", "9e999")
        : /^-?\d+$/.test(value)
          ? `${value}.0`
          : value
    case "blob":
      return `X'${value.slice(2)}'`
    default:
      return textLiteral(value)
  }
}
