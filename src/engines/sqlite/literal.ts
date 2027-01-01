// How SQLite writes a value inside a statement.
import type { Value } from "../../core/index.ts"

/**
 * The numbers of the types of SQLite, as `typeOid` has them: the four classes that a cell can have,
 * and the columns declared as `NUMERIC`, `DATE` or `BOOLEAN`, which hold any of them. SQLite has no
 * such numbers, these are ours. 0 is a type that is not known.
 */
export const typeNumbers = { integer: 1, real: 2, text: 3, blob: 4, numeric: 5 } as const

const smallestInteger = -(2n ** 63n)
const largestInteger = 2n ** 63n - 1n

/** Whether SQLite reads the text as an integer: a larger one becomes a real, and loses digits. */
function isInteger(text: string): boolean {
  if (!/^-?(?:0|[1-9]\d*)$/.test(text) || text === "-0") return false
  const value = BigInt(text)
  return value >= smallestInteger && value <= largestInteger
}

function isReal(text: string): boolean {
  return /^-?(?:0|[1-9]\d*)(?:\.\d+(?:e[+-]?\d+)?|e[+-]?\d+)$/i.test(text)
}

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
 * `Dialect.literal` of SQLite, the same for every use. Quotes matter here: `1 = '1'` is false
 * between two values that no column gives a type to. Without a known type, a value is text.
 */
export function literal(value: Value, typeOid: number): string {
  if (value === null) return "NULL"
  switch (typeOid) {
    case typeNumbers.integer:
      return isInteger(value) ? value : textLiteral(value)
    case typeNumbers.numeric:
      return isInteger(value) || isReal(value) ? value : textLiteral(value)
    case typeNumbers.real:
      // `3` would be an integer where no column makes it a real.
      if (/^-?\d{1,15}$/.test(value)) return `${value}.0`
      return isReal(value) ? value : textLiteral(value)
    case typeNumbers.blob:
      return /^\\x(?:[0-9a-f]{2})*$/i.test(value) ? `X'${value.slice(2)}'` : textLiteral(value)
    default:
      return textLiteral(value)
  }
}
