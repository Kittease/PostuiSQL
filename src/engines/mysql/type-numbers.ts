// The numbers that stand for the types of MySQL and MariaDB, where PostgreSQL has its OIDs. They start
// from the codes of the protocol, and tell apart what shares a code: bytes and texts, numbers with and
// without a sign, and each ENUM and SET, whose labels are in the type of its column.

/** The codes of the protocol that are used here. */
export const typeCode = {
  tiny: 1,
  short: 2,
  long: 3,
  float: 4,
  double: 5,
  timestamp: 7,
  longLong: 8,
  medium: 9,
  date: 10,
  time: 11,
  dateTime: 12,
  year: 13,
  varchar: 15,
  bit: 16,
  vector: 242,
  json: 245,
  decimal: 246,
  enum: 247,
  set: 248,
  tinyBlob: 249,
  blob: 252,
  varString: 253,
  string: 254,
  geometry: 255,
} as const

/** What a type is for the SQL that writes or compares its values. */
export type TypeClass =
  | "boolean"
  | "integer"
  | "decimal"
  | "float"
  | "double"
  | "bit"
  | "bytes"
  | "vector"
  | "date"
  | "json"
  | "enum"
  | "set"
  | "address"
  | "text"

/** `TINYINT(1)`, which is what `BOOLEAN` is. Its code is that of any `TINYINT`. */
export const booleanType = 0x101

/** Types of MariaDB, which the protocol calls `CHAR` and only names beside. */
export const uuidType = 0x102
export const inet4Type = 0x103
export const inet6Type = 0x104

/**
 * The number of a type that holds bytes, such as `BLOB` and `VARBINARY`. Its code is also that of a
 * text, such as `TEXT` and `VARCHAR`: only the character set tells them apart.
 */
export function bytesType(code: number): number {
  return 0x200 + code
}

/** The number of a type of numbers that has no sign, such as `INT UNSIGNED`. */
export function unsignedType(code: number): number {
  return 0x400 + code
}

/** The number of a type of numbers written with zeros before them. It never has a sign. */
export function zerofillType(code: number): number {
  return 0x800 + code
}

const geometryType = bytesType(typeCode.geometry)
const vectorType = bytesType(typeCode.vector)

const classes: ReadonlyMap<number, TypeClass> = new Map<number, TypeClass>([
  [booleanType, "boolean"],
  [typeCode.tiny, "integer"],
  [typeCode.short, "integer"],
  [typeCode.long, "integer"],
  [typeCode.longLong, "integer"],
  [typeCode.medium, "integer"],
  [typeCode.year, "integer"],
  [typeCode.float, "float"],
  [typeCode.double, "double"],
  [typeCode.decimal, "decimal"],
  [typeCode.bit, "bit"],
  [typeCode.timestamp, "date"],
  [typeCode.date, "date"],
  [typeCode.time, "date"],
  [typeCode.dateTime, "date"],
  [typeCode.json, "json"],
  [typeCode.enum, "enum"],
  [typeCode.set, "set"],
  [uuidType, "address"],
  [inet4Type, "address"],
  [inet6Type, "address"],
  [vectorType, "vector"],
  [geometryType, "bytes"],
])

/** How the values of a type are written. A type that is not known, such as 0, is a text. */
export function classOf(typeOid: number): TypeClass {
  const declared = declaredType(typeOid)
  if (declared !== null) {
    return declared.kind
  }
  if (typeOid >= 0x400) {
    return classes.get(typeOid & 0xff) ?? "text"
  }
  return classes.get(typeOid) ?? (typeOid >= 0x200 ? "bytes" : "text")
}

/** An `ENUM` or a `SET` with its labels. */
export interface DeclaredType {
  readonly kind: "enum" | "set"
  /** In the order of the declaration, which is the one that sorts them. */
  readonly labels: readonly string[]
}

/** The first number of the declared types, above those of all the others. */
const firstDeclared = 0x10000

const declaredTypes: DeclaredType[] = []
const declaredNumbers = new Map<string, number>()

/** The labels of an `ENUM` or a `SET` that was declared, or null for any other number. */
export function declaredType(typeOid: number): DeclaredType | null {
  const index = typeOid - firstDeclared
  return index >= 0 && index < declaredTypes.length ? (declaredTypes[index] ?? null) : null
}

/** The number of these labels: the same as long as the program runs, whatever the column. */
function numberOfLabels(kind: "enum" | "set", labels: readonly string[]): number {
  const key = JSON.stringify([kind, ...labels])
  const known = declaredNumbers.get(key)
  if (known !== undefined) {
    return known
  }
  const number = firstDeclared + declaredTypes.length
  declaredTypes.push({ kind, labels })
  declaredNumbers.set(key, number)
  return number
}

/** The types by the name that the servers give them, then by the other names that SQL has. */
const numbers: ReadonlyMap<string, number> = new Map<string, number>([
  ["tinyint", typeCode.tiny],
  ["smallint", typeCode.short],
  ["mediumint", typeCode.medium],
  ["int", typeCode.long],
  ["bigint", typeCode.longLong],
  ["float", typeCode.float],
  ["double", typeCode.double],
  ["decimal", typeCode.decimal],
  ["boolean", booleanType],
  ["bit", typeCode.bit],
  ["year", typeCode.year],
  ["date", typeCode.date],
  ["time", typeCode.time],
  ["datetime", typeCode.dateTime],
  ["timestamp", typeCode.timestamp],
  ["char", typeCode.string],
  ["varchar", typeCode.varString],
  ["tinytext", typeCode.blob],
  ["text", typeCode.blob],
  ["mediumtext", typeCode.blob],
  ["longtext", typeCode.blob],
  ["binary", bytesType(typeCode.string)],
  ["varbinary", bytesType(typeCode.varString)],
  ["tinyblob", bytesType(typeCode.blob)],
  ["blob", bytesType(typeCode.blob)],
  ["mediumblob", bytesType(typeCode.blob)],
  ["longblob", bytesType(typeCode.blob)],
  ["enum", typeCode.enum],
  ["set", typeCode.set],
  ["json", typeCode.json],
  ["vector", vectorType],
  ["geometry", geometryType],
  ["point", geometryType],
  ["linestring", geometryType],
  ["polygon", geometryType],
  ["multipoint", geometryType],
  ["multilinestring", geometryType],
  ["multipolygon", geometryType],
  ["geometrycollection", geometryType],
  ["geomcollection", geometryType],
  ["uuid", uuidType],
  ["inet4", inet4Type],
  ["inet6", inet6Type],
  // The other names.
  ["bool", booleanType],
  ["integer", typeCode.long],
  ["double precision", typeCode.double],
  ["real", typeCode.double],
  ["numeric", typeCode.decimal],
  ["dec", typeCode.decimal],
  ["character", typeCode.string],
  ["character varying", typeCode.varString],
])

/** Those that can have `UNSIGNED` and `ZEROFILL` after them. */
const numeric: ReadonlySet<number> = new Set<number>([
  typeCode.tiny,
  typeCode.short,
  typeCode.medium,
  typeCode.long,
  typeCode.longLong,
  typeCode.float,
  typeCode.double,
  typeCode.decimal,
])

/** The number of a type of numbers, with what comes after its name. Any other keeps its code. */
export function numericType(code: number, isUnsigned: boolean, isZerofill: boolean): number {
  if (!numeric.has(code)) {
    return code
  }
  return isZerofill ? zerofillType(code) : isUnsigned ? unsignedType(code) : code
}

/**
 * The number of a type as SQL writes it, such as `int(5) unsigned` or `enum('a','b')`, or null when
 * there is none. Both servers give this text for each column, in `information_schema`. MariaDB calls
 * `JSON` a `longtext`: only the check of the column tells.
 */
export function typeNumberOf(declaration: string): number | null {
  const text = declaration.trim()
  const list = /^(enum|set)\s*\((.*)\)/is.exec(text)
  if (list !== null) {
    const kind = (list[1] ?? "").toLowerCase() === "set" ? "set" : "enum"
    return numberOfLabels(kind, readLabels(list[2] ?? ""))
  }
  const parts = /^([a-z][a-z\d]*(?:\s+(?:precision|varying))?)\s*(?:\(([^)]*)\))?\s*(.*)$/is.exec(
    text,
  )
  const number = numbers.get((parts?.[1] ?? "").toLowerCase().replace(/\s+/g, " "))
  if (number === undefined) {
    return null
  }
  const attributes = (parts?.[3] ?? "").toLowerCase().split(/\s+/)
  const isZerofill = attributes.includes("zerofill")
  const isUnsigned = attributes.includes("unsigned")
  if (number === typeCode.tiny && parts?.[2]?.trim() === "1" && !isUnsigned && !isZerofill) {
    return booleanType
  }
  return numericType(number, isUnsigned, isZerofill)
}

const escapes: ReadonlyMap<string, string> = new Map([
  ["n", "\n"],
  ["r", "\r"],
  ["0", "\0"],
])

/** Reads the labels between the parentheses: strings in quotes, with the escapes of both servers. */
function readLabels(list: string): string[] {
  const labels: string[] = []
  for (const [, label = ""] of list.matchAll(/'((?:[^'\\]|\\[\s\S]|'')*)'/g)) {
    labels.push(
      label.replace(/''|\\([\s\S])/g, (pair, escaped: string | undefined) =>
        pair === "''" ? "'" : (escapes.get(escaped ?? "") ?? escaped ?? ""),
      ),
    )
  }
  return labels
}
