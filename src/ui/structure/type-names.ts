// The short names of types, those that the header of the grid uses too.
import type { Field, TypeRegistry } from "../../core/index.ts"

/** The long names of the SQL standard that `format_type` writes, and what everybody types. */
const shortNames: readonly (readonly [long: RegExp, short: string])[] = [
  [/^timestamp(\(\d\))? with time zone/, "timestamptz$1"],
  [/^timestamp(\(\d\))? without time zone/, "timestamp$1"],
  [/^time(\(\d\))? with time zone/, "timetz$1"],
  [/^time(\(\d\))? without time zone/, "time$1"],
  [/^character varying/, "varchar"],
  [/^character(?=[([]|$)/, "char"],
]

/** Shortens the type of a column: `timestamp(3) with time zone` becomes `timestamptz(3)`. */
export function shortTypeName(typeName: string): string {
  for (const [long, short] of shortNames) {
    if (long.test(typeName)) {
      return typeName.replace(long, short)
    }
  }
  return typeName
}

/** The type of a column of a result, with its length or precision. */
export function fieldTypeName(field: Field, types: TypeRegistry): string {
  return types.nameOf(field)
}
