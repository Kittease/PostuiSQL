// The types of MySQL and MariaDB, as the interface asks about them.
import type {
  Codec,
  Field,
  FilterOperator,
  TextUse,
  TypeRegistry,
  ValueOutput,
} from "../../core/index.ts"
import {
  bitCodec,
  booleanCodec,
  bytesCodec,
  dateCodec,
  dateTimeCodec,
  decimalCodec,
  enumCodec,
  floatCodec,
  integerCodec,
  jsonCodec,
  setCodec,
  textCodec,
  timeCodec,
  unknownCodec,
  uuidCodec,
  yearCodec,
} from "./codecs.ts"
import {
  booleanType,
  bytesType,
  classOf,
  declaredType,
  inet4Type,
  inet6Type,
  numericType,
  typeCode,
  typeNumberOf,
  uuidType,
} from "./type-numbers.ts"

/** The codecs by the number of their type, apart from the numbers and the labels. */
const codecs: ReadonlyMap<number, Codec> = new Map<number, Codec>([
  [booleanType, booleanCodec],
  [typeCode.bit, bitCodec],
  [typeCode.year, yearCodec],
  [typeCode.date, dateCodec],
  [typeCode.time, timeCodec],
  [typeCode.dateTime, dateTimeCodec("datetime")],
  [typeCode.timestamp, dateTimeCodec("timestamp")],
  [typeCode.string, textCodec("char")],
  [typeCode.varString, textCodec("varchar")],
  [typeCode.blob, textCodec("text")],
  // Until the catalog tells their labels.
  [typeCode.enum, textCodec("enum")],
  [typeCode.set, textCodec("set")],
  [typeCode.json, jsonCodec],
  [bytesType(typeCode.string), bytesCodec("binary")],
  [bytesType(typeCode.varString), bytesCodec("varbinary")],
  [bytesType(typeCode.blob), bytesCodec("blob")],
  [bytesType(typeCode.vector), bytesCodec("vector")],
  [bytesType(typeCode.geometry), bytesCodec("geometry")],
  [uuidType, uuidCodec],
  [inet4Type, textCodec("inet4")],
  [inet6Type, textCodec("inet6")],
])

/** The codecs of the types of numbers, each with and without a sign. */
function numberCodecs(): ReadonlyMap<number, Codec> {
  const found = new Map<number, Codec>()
  const add = (
    code: number,
    name: string,
    create: (typeName: string, isUnsigned: boolean) => Codec,
  ) => {
    found.set(code, create(name, false))
    const unsigned = create(`${name} unsigned`, true)
    found.set(numericType(code, true, false), unsigned)
    found.set(numericType(code, true, true), unsigned)
  }
  const integers: [code: number, name: string, min: string, max: string, unsignedMax: string][] = [
    [typeCode.tiny, "tinyint", "-128", "127", "255"],
    [typeCode.short, "smallint", "-32768", "32767", "65535"],
    [typeCode.medium, "mediumint", "-8388608", "8388607", "16777215"],
    [typeCode.long, "int", "-2147483648", "2147483647", "4294967295"],
    [
      typeCode.longLong,
      "bigint",
      "-9223372036854775808",
      "9223372036854775807",
      "18446744073709551615",
    ],
  ]
  for (const [code, name, min, max, unsignedMax] of integers) {
    add(code, name, (typeName, isUnsigned) =>
      integerCodec(typeName, isUnsigned ? "0" : min, isUnsigned ? unsignedMax : max),
    )
  }
  add(typeCode.decimal, "decimal", decimalCodec)
  add(typeCode.float, "float", (name, isUnsigned) => floatCodec(name, true, isUnsigned))
  add(typeCode.double, "double", (name, isUnsigned) => floatCodec(name, false, isUnsigned))
  return found
}

const numbers = numberCodecs()

/** The codecs of the types that the catalog declared, which are made once for all the columns. */
const declaredCodecs = new Map<number, Codec>()

function codecOf(typeOid: number): Codec {
  const known = codecs.get(typeOid) ?? numbers.get(typeOid) ?? declaredCodecs.get(typeOid)
  if (known !== undefined) {
    return known
  }
  const declared = declaredType(typeOid)
  if (declared === null) {
    return unknownCodec(typeOid)
  }
  const { kind, labels } = declared
  const codec = kind === "enum" ? enumCodec(labels) : setCodec(labels)
  declaredCodecs.set(typeOid, codec)
  return codec
}

const nullChecks: readonly FilterOperator[] = ["IS NULL", "IS NOT NULL"]
const equalities: readonly FilterOperator[] = ["=", "<>"]
const orders: readonly FilterOperator[] = ["<", "<=", ">", ">="]

/** Neither server has `ILIKE`: whether `LIKE` ignores the case depends on the collation. */
function operatorsOf(typeOid: number): readonly FilterOperator[] {
  switch (classOf(typeOid)) {
    case "boolean":
    case "json":
      return [...equalities, ...nullChecks]
    case "vector":
      return nullChecks
    case "enum":
      return [...equalities, "IN", ...nullChecks]
    case "set":
      return [...equalities, "LIKE", "IN", ...nullChecks]
    case "text":
      return [...equalities, ...orders, "LIKE", "IN", ...nullChecks]
    default:
      return [...equalities, ...orders, "IN", ...nullChecks]
  }
}

function outputOf(typeOid: number): ValueOutput {
  switch (classOf(typeOid)) {
    case "boolean":
      return "boolean"
    case "integer":
      return "whole-number"
    case "decimal":
    case "float":
    case "double":
      return "number"
    case "json":
      return "json"
    default:
      return "text"
  }
}

function textUseOf(typeOid: number): TextUse | null {
  if (typeOid === typeCode.varString || typeOid === typeCode.blob) {
    return "plain"
  }
  return typeOid === typeCode.string ? "special" : null
}

/** What comes before `text` and `blob`, by the most characters or bytes that the column takes. */
function sizePrefix(size: number): string {
  return size <= 0xff ? "tiny" : size <= 0xffff ? "" : size <= 0xffffff ? "medium" : "long"
}

/**
 * The name of a type with its length or its precision. The modifier is the one of `modifierOf` in
 * `client/values.ts`.
 */
function nameOf({ typeOid, typeModifier }: Field): string {
  const name = codecOf(typeOid).typeName
  if (typeModifier < 0) {
    return name
  }
  if (name === "text" || name === "blob") {
    return `${sizePrefix(typeModifier)}${name}`
  }
  const size =
    classOf(typeOid) === "decimal"
      ? `(${Math.floor(typeModifier / 100)},${typeModifier % 100})`
      : `(${typeModifier})`
  return name.replace(/^\w+/, (first) => `${first}${size}`)
}

const unreadable =
  "its text has the character \uFFFD, which also stands for what cannot be read, so what the server holds is not known. Write an UPDATE or a DELETE to change it"

const binaryInJson =
  "its JSON holds binary data, which would become a text. Write an UPDATE or a DELETE to change it"

/**
 * Says why a value cannot be written back as it was read, or null when it can.
 *
 * MariaDB stores halves of surrogate pairs in UTF-8, both servers do in UCS-2, and some character sets
 * have codes without a character. A date such as `0000-00-00` is not locked, although a strict server
 * refuses to write it: it is found as it is, so that its row can be repaired or deleted.
 */
function lockOf(typeOid: number, value: string, comparesJson: boolean): string | null {
  switch (classOf(typeOid)) {
    case "json":
      if (comparesJson) {
        // MySQL checks the text of its JSON, and writes there what is not JSON in its own way.
        return /"base64:type\d+:/.test(value) ? binaryInJson : null
      }
      return value.includes("\uFFFD") ? unreadable : null
    case "text":
    case "enum":
    case "set":
      return value.includes("\uFFFD") ? unreadable : null
    default:
      return null
  }
}

/**
 * Makes `Engine.types` of a server of the family. These servers let nobody define a type, so the
 * registry is the same for every connection: the labels of an `ENUM` come with the type of its column.
 *
 * @param comparesJson whether JSON is a type of its own, which has no useful order.
 * @param hasAddresses whether `UUID`, `INET4` and `INET6` exist.
 */
export function createTypes(comparesJson: boolean, hasAddresses: boolean): () => TypeRegistry {
  const registry: TypeRegistry = {
    codec: codecOf,
    oid(name) {
      const number = typeNumberOf(name)
      return number !== null && classOf(number) === "address" && !hasAddresses ? null : number
    },
    operators: operatorsOf,
    isOrdered(typeOid) {
      const type = classOf(typeOid)
      return type !== "vector" && !(type === "json" && comparesJson)
    },
    labels(typeOid) {
      const declared = declaredType(typeOid)
      return declared?.kind === "enum" ? declared.labels : null
    },
    output: outputOf,
    elementOid: () => null,
    nameOf,
    textUse: ({ typeOid }) => textUseOf(typeOid),
    lockOf: (typeOid, value) => lockOf(typeOid, value, comparesJson),
  }
  return () => registry
}

/** `Engine.types` of MySQL. */
export const mysqlTypes = createTypes(true, false)
