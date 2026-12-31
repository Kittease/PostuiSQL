// How PostgreSQL writes a value inside a statement.
import { type LiteralUse, quoteLiteral, type Value } from "../../core/index.ts"
import { isNumberText } from "../../io/numbers.ts"

const booleanType = 16
const numericType = 1700

/** int8, int2 and int4. */
const integerTypes: ReadonlySet<number> = new Set([20, 21, 23])

/**
 * The numbers that a condition has without quotes: integers, float8 and numeric. Not float4: `0.1`
 * is a float8 beside it, and no float4 is equal to that, while `'0.1'` is read as a float4.
 */
const comparedNumberTypes: ReadonlySet<number> = new Set([20, 21, 23, 701, 1700])

/** Every type of number. Where a value is assigned, a float4 is read the same without quotes. */
const numberTypes: ReadonlySet<number> = new Set([20, 21, 23, 700, 701, 1700])

const plainNumber = /^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i

/** `Dialect.literal` of PostgreSQL. A quoted value takes the type of the column it is for. */
export function literal(value: Value, typeOid: number, use: LiteralUse): string {
  if (value === null) return "NULL"
  switch (use) {
    case "condition":
      return conditionLiteral(value, typeOid)
    case "change":
      return changeLiteral(value, typeOid)
    case "export":
      return exportLiteral(value, typeOid)
  }
}

function conditionLiteral(value: string, typeOid: number): string {
  if (typeOid === booleanType && (value === "t" || value === "true")) return "true"
  if (typeOid === booleanType && (value === "f" || value === "false")) return "false"
  return comparedNumberTypes.has(typeOid) && plainNumber.test(value) ? value : quoteLiteral(value)
}

/**
 * Writes a value so that the server reads it as it reads the parameter. A bare number is only used
 * where that holds: a bare 0.1 is not equal to a `real` 0.1, and a bare 1.5 is rounded by an
 * `integer` column that refuses the parameter.
 */
function changeLiteral(value: string, typeOid: number): string {
  if (typeOid === booleanType && (value === "t" || value === "f")) {
    return value === "t" ? "true" : "false"
  }
  const bare =
    (integerTypes.has(typeOid) && /^-?\d+$/.test(value)) ||
    (typeOid === numericType && /^-?\d+(\.\d+)?$/.test(value))
  return bare ? value : quoteLiteral(value)
}

/** Writes a value that the server sent, to give it to a column of the same type. */
function exportLiteral(value: string, typeOid: number): string {
  if (typeOid === booleanType) return value === "t" || value === "true" ? "true" : "false"
  // A bare -0 is the integer 0, so a float would lose its sign.
  const bare = numberTypes.has(typeOid) && isNumberText(value) && !/^-[0.]+$/.test(value)
  return bare ? value : quoteLiteral(value)
}
