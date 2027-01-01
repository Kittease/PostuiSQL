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

/** Whether a number means the same without quotes, for that use. */
function isBare(value: string, type: "integer" | "decimal" | "float", use: LiteralUse): boolean {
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
        return quoteLiteral(value)
      case "integer":
      case "decimal":
      case "float":
        return isBare(value, type, use) ? value : quoteLiteral(value)
      case "bit":
        return /^[01]+$/.test(value) ? `b'${value}'` : quoteLiteral(value)
      case "bytes":
        // The text of bytes is `\x4142`, which is another value for these servers.
        return /^\\x(?:[\da-f]{2})*$/i.test(value) ? `X'${value.slice(2)}'` : quoteLiteral(value)
      case "json":
        return comparesJson && use === "condition"
          ? `CAST(${quoteLiteral(value)} AS JSON)`
          : quoteLiteral(value)
      case "text":
        return quoteLiteral(value)
    }
  }
}
