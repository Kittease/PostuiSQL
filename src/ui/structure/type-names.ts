// The short names of types, those that the header of the grid uses too.
import type { Field } from "../../core/index.ts"
import type { TypeRegistry } from "../../pg/types/index.ts"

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

/** The length or the precision that a type modifier holds, such as `(10,2)`, or nothing. */
function sizeOf(name: string, modifier: number): string {
  if (modifier < 0) {
    return ""
  }
  switch (name) {
    case "numeric": {
      const packed = modifier - 4
      const digits = (packed >> 16) & 0xffff
      // The scale has 11 bits, the first one for its sign.
      const scale = ((packed & 0x7ff) ^ 0x400) - 0x400
      return `(${digits},${scale})`
    }
    case "char":
    case "varchar":
      return `(${modifier - 4})`
    case "bit":
    case "bit varying":
    case "time":
    case "timetz":
    case "timestamp":
    case "timestamptz":
      return `(${modifier})`
    default:
      return ""
  }
}

/** The type of a column of a result, with its length or precision. */
export function fieldTypeName({ typeOid, typeModifier }: Field, types: TypeRegistry): string {
  const { typeName } = types.codec(typeOid)
  const element = typeName.endsWith("[]") ? typeName.slice(0, -2) : typeName
  return element + sizeOf(element, typeModifier) + typeName.slice(element.length)
}
