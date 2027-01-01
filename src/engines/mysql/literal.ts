// How MySQL and MariaDB write a value inside a statement.
import type { LiteralUse, Value } from "../../core/index.ts"
import { classOf } from "./type-numbers.ts"

const plainNumber = /^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i

/**
 * Writes a text as a string. A backslash is doubled, as the servers read it unless `sql_mode` has
 * `NO_BACKSLASH_ESCAPES`. A quote is doubled too and never follows a backslash, so that no mode can
 * end the string before its end.
 */
export function quoteLiteral(text: string): string {
  const escaped = text.replaceAll("\\", "\\\\").replaceAll("'", "''").replaceAll("\0", "\\0")
  return `'${escaped}'`
}

/** The digits of bytes written as `\x4142`, or null for another text. */
export function hexOf(value: string): string | null {
  const hex = value.slice(2)
  // No group is repeated here: the text can have millions of characters.
  return /^\\x/i.test(value) && hex.length % 2 === 0 && !/[^\da-f]/i.test(hex) ? hex : null
}

/**
 * The value of a `FLOAT` with the digits that find it. The server compares it as a `DOUBLE`, and the
 * `FLOAT` that is shown as `0.1` is then 0.10000000149011612.
 */
export function exactFloat(value: string): string {
  return plainNumber.test(value) ? String(Math.fround(Number(value))) : value
}

/** The largest `FLOAT`. */
const largestFloat = Math.fround(3.4028234e38)

/**
 * The value of a `FLOAT` as a column takes it. The fewest digits of the largest one, 3.4028235e38, are
 * above it, and the servers refuse them.
 */
export function storableFloat(value: string): string {
  return Math.abs(Number(value)) > largestFloat ? exactFloat(value) : value
}

/** Whether a number means the same without quotes, for that use. */
function isBare(
  value: string,
  type: "integer" | "decimal" | "float" | "double",
  use: LiteralUse,
): boolean {
  if (!plainNumber.test(value)) return false
  // A bare -0 is the integer 0, so a float would lose its sign.
  if (use === "export") return !/^-[0.]+$/.test(value)
  if (use === "condition") return true
  // As a parameter, the value is a text: a bare 1.5 would be rounded by an integer column.
  return type === "integer" ? /^-?\d+$/.test(value) : type === "decimal" && !/e/i.test(value)
}

/**
 * Makes `Dialect.literal`.
 *
 * @param comparesJson whether JSON is a type of its own, which no string is equal to. Otherwise it is
 * a text.
 */
export function createLiteral(
  comparesJson: boolean,
): (value: Value, typeOid: number, use: LiteralUse) => string {
  return (value, typeOid, use) => {
    if (value === null) return "NULL"
    const type = classOf(typeOid)
    switch (type) {
      case "boolean":
        if (value === "t" || (value === "true" && use !== "change")) return "true"
        if (value === "f" || (value === "false" && use !== "change")) return "false"
        // It holds any number of a `TINYINT`.
        return isBare(value, "integer", use) ? value : quoteLiteral(value)
      case "float": {
        const shown = use === "condition" ? exactFloat(value) : storableFloat(value)
        return isBare(shown, type, use) ? shown : quoteLiteral(shown)
      }
      case "integer":
      case "decimal":
      case "double":
        return isBare(value, type, use) ? value : quoteLiteral(value)
      case "bit":
        return /^[01]+$/.test(value) ? `b'${value}'` : quoteLiteral(value)
      case "bytes":
      case "vector": {
        // The text of bytes is `\x4142`, which is another value for these servers.
        const hex = hexOf(value)
        return hex === null ? quoteLiteral(value) : `X'${hex}'`
      }
      case "json":
        return comparesJson && use === "condition"
          ? `CAST(${quoteLiteral(value)} AS JSON)`
          : quoteLiteral(value)
      case "date":
      case "enum":
      case "set":
      case "address":
      case "text":
        return quoteLiteral(value)
    }
  }
}
