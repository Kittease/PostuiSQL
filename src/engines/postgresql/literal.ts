// How PostgreSQL writes a value inside a statement.
import { quoteLiteral, type Value } from "../../core/index.ts"

const booleanType = 16
/**
 * int8, int2, int4, float8 and numeric. Not float4: `0.1` is a float8 beside it, and no float4 is
 * equal to that, while `'0.1'` is read as a float4.
 */
const bareNumberTypes: ReadonlySet<number> = new Set([20, 21, 23, 701, 1700])
const plainNumber = /^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i

/** `Dialect.literal` of PostgreSQL. A quoted value takes the type of what it is compared with. */
export function literal(value: Value, typeOid: number): string {
  if (value === null) return "NULL"
  if (typeOid === booleanType && (value === "t" || value === "true")) return "true"
  if (typeOid === booleanType && (value === "f" || value === "false")) return "false"
  return bareNumberTypes.has(typeOid) && plainNumber.test(value) ? value : quoteLiteral(value)
}
