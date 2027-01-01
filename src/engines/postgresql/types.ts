// The types of PostgreSQL, as the interface asks about them.
import type {
  Codec,
  Column,
  Field,
  FilterOperator,
  TextUse,
  TypeDefinition,
  TypeRegistry,
  ValueOutput,
} from "../../core/index.ts"
import { createTypeRegistry as createCodecRegistry } from "../../pg/types/index.ts"

const boolOid = 16

/** json and jsonb. */
const jsonTypes: ReadonlySet<number> = new Set([114, 3802])

/** `smallint`, `integer` and `bigint`. */
const wholeNumbers: ReadonlySet<number> = new Set([20, 21, 23])

/** `real`, `double precision` and `numeric`. */
const otherNumbers: ReadonlySet<number> = new Set([700, 701, 1700])

/** Array type to element type, for the built-in types whose elements are told apart. */
const elements: ReadonlyMap<number, number> = new Map([
  [199, 114], // json
  [1000, boolOid],
  [1001, 17], // bytea
  [1002, 18], // "char"
  [1003, 19], // name
  [1005, 21], // int2
  [1007, 23], // int4
  [1009, 25], // text
  [1014, 1042], // char(n)
  [1015, 1043], // varchar
  [1016, 20], // int8
  [1021, 700], // float4
  [1022, 701], // float8
  [1028, 26], // oid
  [1041, 869], // inet
  [1115, 1114], // timestamp
  [1182, 1082], // date
  [1183, 1083], // time
  [1185, 1184], // timestamptz
  [1187, 1186], // interval
  [1231, 1700], // numeric
  [1270, 1266], // timetz
  [2951, 2950], // uuid
  [3807, 3802], // jsonb
])

/**
 * The types that PostgreSQL cannot sort, and whose `=` does not exist or compares something else,
 * such as the area of a box: json, xml, jsonpath, refcursor, point, path, box, polygon and circle,
 * and the arrays of each.
 */
const unorderedTypes: ReadonlySet<number> = new Set([
  114, 199, 142, 143, 4072, 4073, 1790, 2201, 600, 1017, 602, 1019, 603, 1020, 604, 1027, 718, 719,
])

/** "char", name, text, char and varchar: the types that LIKE takes. */
const stringTypes: ReadonlySet<number> = new Set([18, 19, 25, 1042, 1043])

/** text and varchar: the types that names are written in. */
const plainTexts: ReadonlySet<number> = new Set([25, 1043])

const paddedTextOid = 1042

/** xid, which has no order, then cid and line, which do not have `<>` either. */
const equalityTypes: ReadonlyMap<number, readonly FilterOperator[]> = new Map([
  [28, ["=", "<>", "IN"]],
  [29, ["=", "IN"]],
  [628, ["=", "IN"]],
])

const nullChecks: readonly FilterOperator[] = ["IS NULL", "IS NOT NULL"]
const equalities: readonly FilterOperator[] = ["=", "<>"]
const orders: readonly FilterOperator[] = ["<", "<=", ">", ">="]
const patterns: readonly FilterOperator[] = ["LIKE", "ILIKE"]

function operatorsOf(oid: number, codec: Codec): readonly FilterOperator[] {
  if (unorderedTypes.has(oid)) {
    return nullChecks
  }
  if (codec.kind === "boolean") {
    return [...equalities, ...nullChecks]
  }
  const known = equalityTypes.get(oid)
  if (known !== undefined) {
    return [...known, ...nullChecks]
  }
  // An extension type has another OID in each database.
  const isString = stringTypes.has(oid) || /^(?:.*\.)?citext$/.test(codec.typeName)
  return [...equalities, ...orders, ...(isString ? patterns : []), "IN", ...nullChecks]
}

function outputOf(oid: number): ValueOutput {
  if (oid === boolOid) {
    return "boolean"
  }
  if (wholeNumbers.has(oid)) {
    return "whole-number"
  }
  return otherNumbers.has(oid) ? "number" : jsonTypes.has(oid) ? "json" : "text"
}

/** The type of the elements, for an array of a type that the database defines. */
function definedElement(oid: number, definitions: readonly TypeDefinition[]): number | null {
  // A type without an array type has 0 in its place.
  const type = oid === 0 ? undefined : definitions.find(({ arrayOid }) => arrayOid === oid)
  if (type === undefined) {
    return null
  }
  if (type.kind === "other") {
    // The text of an array is only read when commas separate its elements.
    return (type.delimiter ?? ",") === "," ? type.oid : null
  }
  return type.kind === "domain" ? baseOf(type.baseOid, definitions) : type.oid
}

/** The type under a domain, which can be based on another domain. */
function baseOf(oid: number, definitions: readonly TypeDefinition[]): number {
  const type = definitions.find((one) => one.oid === oid)
  return type?.kind === "domain" ? baseOf(type.baseOid, definitions) : oid
}

/** `char(n)`, `citext` and the domains on a text are texts too, but seldom names. */
function textUseOf(
  { typeOid, typeName }: Column,
  definitions: readonly TypeDefinition[],
): TextUse | null {
  if (plainTexts.has(typeOid)) {
    return "plain"
  }
  const base = baseOf(typeOid, definitions)
  const name = definitions.find(({ oid }) => oid === base)?.name ?? ""
  const isText =
    plainTexts.has(base) ||
    base === paddedTextOid ||
    // An extension can be newer than the definitions, which are read when the connection opens.
    typeName === "citext" ||
    /(?:^|\.)citext$/.test(name)
  return isText ? "special" : null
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

function sizedName(typeName: string, modifier: number): string {
  const element = typeName.endsWith("[]") ? typeName.slice(0, -2) : typeName
  return element + sizeOf(element, modifier) + typeName.slice(element.length)
}

/** Creates a registry that knows the built-in types, and those of `Connection.types` when given. */
export function createTypeRegistry(definitions: readonly TypeDefinition[] = []): TypeRegistry {
  const { codec, oid } = createCodecRegistry(definitions)
  return {
    codec,
    oid,
    operators: (type) => operatorsOf(type, codec(type)),
    isOrdered: (type) => !unorderedTypes.has(type),
    labels: (type) => {
      const definition = definitions.find((one) => one.oid === type)
      return definition?.kind === "enum" ? definition.labels : null
    },
    output: outputOf,
    elementOid: (type) => definedElement(type, definitions) ?? elements.get(type) ?? null,
    nameOf: ({ typeOid, typeModifier }: Field) => sizedName(codec(typeOid).typeName, typeModifier),
    textUse: (column) => textUseOf(column, definitions),
    // The server gives every value in a text that it takes back.
    lockOf: () => null,
  }
}
