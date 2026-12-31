// The types of PostgreSQL, as the interface asks about them.
import type {
  Codec,
  Field,
  FilterOperator,
  TypeDefinition,
  TypeRegistry,
  ValueOutput,
} from "../../core/index.ts"
import { boolOid, elementOidOf, isJson, isNumber } from "../../io/types.ts"
import { createTypeRegistry as createCodecRegistry } from "../../pg/types/index.ts"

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

/** xid, which has no order, then cid and line, which do not have `<>` either. */
const equalityTypes: ReadonlyMap<number, readonly FilterOperator[]> = new Map([
  [28, ["=", "<>", "IN"]],
  [29, ["=", "IN"]],
  [628, ["=", "IN"]],
])

/** `smallint`, `integer` and `bigint`. */
const wholeNumbers: ReadonlySet<number> = new Set([20, 21, 23])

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
  return isNumber(oid) ? "number" : isJson(oid) ? "json" : "text"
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
    elementOid: (type) => elementOidOf(type) ?? null,
    nameOf: ({ typeOid, typeModifier }: Field) => sizedName(codec(typeOid).typeName, typeModifier),
  }
}
