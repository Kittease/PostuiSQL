// How a statement of the change queue writes a value, and finds it again. A parameter is sent as a
// text, which these servers convert: some types need more than that, as the text of their values is
// not the one that the server would read.
import type { Value } from "../../core/index.ts"
import type { Part } from "../../db/change-parts.ts"
import { nowWord } from "./codecs.ts"
import { exactFloat, hexOf } from "./literal.ts"
import { classOf, typeCode } from "./type-numbers.ts"

/** The value as an expression of the type of its column. */
function converted(column: string, value: string, typeOid: number): Part[] {
  switch (classOf(typeOid)) {
    case "boolean": {
      const digits = value === "t" ? "1" : value === "f" ? "0" : value
      return [{ column, value: digits, typeOid }]
    }
    case "bit":
      // As a text, `101` would be the bytes of three digits.
      return ["CAST(CONV(", { column, value, typeOid: typeCode.varString }, ", 2, 10) AS UNSIGNED)"]
    case "bytes":
    case "vector": {
      const hex = hexOf(value)
      return hex === null
        ? [{ column, value, typeOid }]
        : ["UNHEX(", { column, value: hex, typeOid: typeCode.varString }, ")"]
    }
    default:
      return [{ column, value, typeOid }]
  }
}

/** The value as what a column of its type is compared with. */
function compared(column: string, value: string, typeOid: number): Part[] {
  return classOf(typeOid) === "float"
    ? [{ column, value: exactFloat(value), typeOid: typeCode.double }]
    : converted(column, value, typeOid)
}

/** What a column receives in an `INSERT` or an `UPDATE`. */
export function assignedParts(column: string, value: Value, typeOid: number): Part[] {
  const isMoment = typeOid === typeCode.dateTime || typeOid === typeCode.timestamp
  if (value === nowWord && isMoment) {
    return ["NOW(6)"]
  }
  return value === null ? [{ column, value, typeOid }] : converted(column, value, typeOid)
}

/**
 * The condition that a column has the value of the key of a row. The collation of a text decides, as
 * it does for the key itself, and the server can use the index.
 *
 * @param name the column as SQL writes it.
 */
export function sameKeyParts(name: string, column: string, value: Value, typeOid: number): Part[] {
  return value === null ? [`${name} IS NULL`] : [`${name} = `, ...compared(column, value, typeOid)]
}

/**
 * The condition that a column still has the value that was read, whatever its type. It is exact: a
 * text that changed only in its case, its accents or its spaces at the end is another one, which the
 * `=` of most collations does not see.
 *
 * @param name the column as SQL writes it.
 */
export function sameValueParts(
  name: string,
  column: string,
  value: Value,
  typeOid: number,
): Part[] {
  if (value === null) {
    return [`${name} IS NULL`]
  }
  switch (classOf(typeOid)) {
    case "text":
    case "json":
      // The JSON of MySQL is not equal to a text, and two equal numbers of it can be written apart.
      return [
        `CONVERT(${name} USING utf8mb4) <=> CAST(`,
        { column, value, typeOid: typeCode.varString },
        " AS BINARY)",
      ]
    case "vector":
      // MySQL compares no two vectors.
      return [`CAST(${name} AS BINARY) <=> `, ...compared(column, value, typeOid)]
    default:
      return [`${name} <=> `, ...compared(column, value, typeOid)]
  }
}
