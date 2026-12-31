import type { TypeDefinition } from "../../core/type-definition.ts"
import { arrayCodec } from "./array.ts"
import type { Codec } from "./codec.ts"
import { dateCodec, intervalCodec, timeCodec, timestampCodec } from "./datetime.ts"
import { readTypeName } from "./names.ts"
import { floatCodec, integerCodec, numericCodec } from "./numbers.ts"
import {
  booleanCodec,
  byteaCodec,
  domainCodec,
  enumCodec,
  jsonCodec,
  textCodec,
  unknownCodec,
  uuidCodec,
} from "./scalars.ts"

/** The types of one database. OIDs of user types differ in each, so a connection has its own. */
export interface CodecRegistry {
  /**
   * The codec of a type. One nobody described gives a codec of kind `unknown`. Look it up once
   * per column, not once per value.
   */
  codec(oid: number): Codec
  /**
   * The OID of a type named as in SQL, such as `int`, `varchar(20)[]` or `order_status`, or null
   * when there is none.
   */
  oid(name: string): number | null
  /** Adds a type and its array type, or replaces them when the type changed. */
  define(type: TypeDefinition): void
}

/** The types with a codec of their own: OID, OID of the array type, codec. */
const builtins: readonly (readonly [oid: number, arrayOid: number, codec: Codec])[] = [
  [16, 1000, booleanCodec],
  [17, 1001, byteaCodec],
  [18, 1002, textCodec('"char"')],
  [19, 1003, textCodec("name")],
  [20, 1016, integerCodec("bigint", "-9223372036854775808", "9223372036854775807")],
  [21, 1005, integerCodec("smallint", "-32768", "32767")],
  [23, 1007, integerCodec("integer", "-2147483648", "2147483647")],
  [25, 1009, textCodec("text")],
  [114, 199, jsonCodec("json")],
  [700, 1021, floatCodec("real", true)],
  [701, 1022, floatCodec("double precision", false)],
  [1042, 1014, textCodec("char")],
  [1043, 1015, textCodec("varchar")],
  [1082, 1182, dateCodec],
  [1083, 1183, timeCodec],
  [1114, 1115, timestampCodec("timestamp", false)],
  [1184, 1185, timestampCodec("timestamptz", true)],
  [1186, 1187, intervalCodec],
  [1700, 1231, numericCodec],
  [2950, 2951, uuidCodec],
  [3802, 3807, jsonCodec("jsonb")],
]

/** Built-in types that stay text, listed for their name and for their arrays. */
const others: readonly (readonly [oid: number, arrayOid: number, name: string])[] = [
  [26, 1028, "oid"],
  [142, 143, "xml"],
  [600, 1017, "point"],
  [601, 1018, "lseg"],
  [602, 1019, "path"],
  [604, 1027, "polygon"],
  [628, 629, "line"],
  [650, 651, "cidr"],
  [718, 719, "circle"],
  [774, 775, "macaddr8"],
  [790, 791, "money"],
  [829, 1040, "macaddr"],
  [869, 1041, "inet"],
  [1266, 1270, "timetz"],
  [1560, 1561, "bit"],
  [1562, 1563, "bit varying"],
  [2205, 2210, "regclass"],
  [2206, 2211, "regtype"],
  [3614, 3643, "tsvector"],
  [3615, 3645, "tsquery"],
  [3904, 3905, "int4range"],
  [3906, 3907, "numrange"],
  [3908, 3909, "tsrange"],
  [3910, 3911, "tstzrange"],
  [3912, 3913, "daterange"],
  [3926, 3927, "int8range"],
  [4072, 4073, "jsonpath"],
]

/** The OIDs of a type and of its array type, which is 0 when there is none. */
interface OidPair {
  readonly oid: number
  readonly arrayOid: number
}

/** Creates a registry that knows the built-in types, and those of `Connection.types` when given. */
export function createTypeRegistry(definitions: readonly TypeDefinition[] = []): CodecRegistry {
  // Types that refer to another one look it up on use, so they follow its later definitions.
  const types = new Map<number, () => Codec>()
  const names = new Map<string, OidPair>()

  const codec = (oid: number): Codec => {
    const find = types.get(oid)
    return find === undefined ? unknownCodec(oid) : find()
  }

  const add = (oid: number, arrayOid: number, find: () => Codec, delimiter: string) => {
    types.set(oid, find)
    if (arrayOid !== 0) {
      types.set(arrayOid, () => arrayCodec(find(), delimiter))
    }
  }

  const define = (type: TypeDefinition) => {
    const { oid, arrayOid, name } = type
    names.set(name, { oid, arrayOid })
    if (type.kind === "enum") {
      const enumeration = enumCodec(name, type.labels)
      add(oid, arrayOid, () => enumeration, ",")
    } else if (type.kind === "domain") {
      const { baseOid } = type
      add(oid, arrayOid, () => domainCodec(name, codec(baseOid)), ",")
    } else {
      const text = textCodec(name)
      add(oid, arrayOid, () => text, type.delimiter ?? ",")
    }
  }

  for (const [oid, arrayOid, builtin] of builtins) {
    add(oid, arrayOid, () => builtin, ",")
    names.set(builtin.typeName, { oid, arrayOid })
  }
  for (const [oid, arrayOid, name] of others) {
    define({ kind: "other", oid, arrayOid, name })
  }
  define({ kind: "other", oid: 603, arrayOid: 1020, name: "box", delimiter: ";" })
  for (const definition of definitions) {
    define(definition)
  }

  const oid = (text: string): number | null => {
    const { name, array } = readTypeName(text)
    // The server leaves out the schema of a type that needs none, which is most often `public`.
    const found = names.get(name) ?? names.get(name.replace(/^public\./, ""))
    const wanted = array ? found?.arrayOid : found?.oid
    return wanted === undefined || wanted === 0 ? null : wanted
  }

  return { codec, oid, define }
}
