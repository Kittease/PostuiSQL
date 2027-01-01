// The text of the values, in the form that every engine of PostuiSQL gives them. A plain statement is
// answered in text, and a prepared one in binary: a value has the same text both ways, apart from a
// FLOAT, whose last digits the server leaves out of its own text.
import type { Row, Value } from "../../../core/index.ts"
import {
  booleanType,
  bytesType,
  inet4Type,
  inet6Type,
  numericType,
  typeCode,
  uuidType,
} from "../type-numbers.ts"
import type { PacketReader } from "./bytes.ts"
import type { ColumnPacket } from "./packets.ts"

/** What the flags of a column say of its type. */
const flag = { unsigned: 0x20, zerofill: 0x40, enum: 0x100, set: 0x800 } as const

/** The character set of what is not text. Numbers, dates and JSON have it too. */
const binaryCharset = 63

/** The most bytes of a character: the sessions ask for `utf8mb4`. */
const bytesPerCharacter = 4

/** The decimals of a number that has as many as it needs. */
const anyDecimals = 31

/** Whether the labels of a column are in its type. Its values come as a `CHAR`. */
export function hasLabels({ flags }: ColumnPacket): boolean {
  return (flags & (flag.enum | flag.set)) !== 0
}

/** Whether a column holds bytes. MariaDB has types that are written as text, such as `uuid`. */
function holdsBytes(column: ColumnPacket): boolean {
  const { type, charset, extendedType } = column
  if (type === typeCode.geometry || type === typeCode.vector) {
    return true
  }
  const isString = type === typeCode.varchar || type >= typeCode.tinyBlob
  return isString && charset === binaryCharset && extendedType === "" && !hasLabels(column)
}

/** Whether it is a `TINYINT(1)`: the only width that says something of the values. */
function isBoolean({ type, length, flags }: ColumnPacket): boolean {
  return type === typeCode.tiny && length === 1 && (flags & (flag.unsigned | flag.zerofill)) === 0
}

/** The codes that stand for one type, whatever the longest text it takes. */
function usualCode(type: number): number {
  if (type === typeCode.varchar) {
    return typeCode.varString
  }
  return type >= typeCode.tinyBlob && type < typeCode.blob ? typeCode.blob : type
}

/**
 * The number of the type of a column, as `Field.typeOid` and the catalog have it. That of an `ENUM` or
 * of a `SET` does not tell its labels: see `toField`.
 */
export function typeNumber(column: ColumnPacket): number {
  // MariaDB stores some types as a text, and only says what they are beside.
  switch (column.extendedType) {
    case "json":
      return typeCode.json
    case "uuid":
      return uuidType
    case "inet4":
      return inet4Type
    case "inet6":
      return inet6Type
    default:
      break
  }
  const { flags } = column
  if (hasLabels(column)) {
    return (flags & flag.enum) !== 0 ? typeCode.enum : typeCode.set
  }
  if (isBoolean(column)) {
    return booleanType
  }
  const code = usualCode(column.type)
  return holdsBytes(column)
    ? bytesType(code)
    : numericType(code, (flags & flag.unsigned) !== 0, (flags & flag.zerofill) !== 0)
}

/**
 * The length or the precision of a type, for `Field.typeModifier`, or -1 for none. The precision of a
 * `DECIMAL` is a hundred times the count of its digits, plus the count of its decimals.
 */
export function modifierOf(column: ColumnPacket): number {
  const { type, length, flags, decimals, extendedType } = column
  if (extendedType !== "" || hasLabels(column)) {
    return -1
  }
  switch (usualCode(type)) {
    case typeCode.decimal: {
      const sign = (flags & flag.unsigned) === 0 ? 1 : 0
      return (length - sign - (decimals > 0 ? 1 : 0)) * 100 + decimals
    }
    case typeCode.bit:
      return length
    case typeCode.time:
    case typeCode.dateTime:
    case typeCode.timestamp:
      return decimals > 0 && decimals <= 6 ? decimals : -1
    case typeCode.string:
    case typeCode.varString:
    case typeCode.blob:
      return holdsBytes(column) ? length : Math.floor(length / bytesPerCharacter)
    default:
      return -1
  }
}

/** Reads a row of a plain statement. */
export function readTextRow(reader: PacketReader, columns: readonly ColumnPacket[]): Row {
  const row: Value[] = []
  for (const column of columns) {
    if (reader.peek() === 0xfb) {
      reader.int1()
      row.push(null)
    } else {
      row.push(writtenText(reader, column))
    }
  }
  return row
}

/** Reads a row of a prepared statement. */
export function readBinaryRow(reader: PacketReader, columns: readonly ColumnPacket[]): Row {
  reader.int1()
  // A bit for each column, after two that are not used.
  const nulls = reader.bytes(Math.floor((columns.length + 9) / 8))
  const row: Value[] = []
  for (const [index, column] of columns.entries()) {
    const bit = index + 2
    const isNull = (nulls.readUInt8(Math.floor(bit / 8)) & (1 << (bit % 8))) !== 0
    row.push(isNull ? null : binaryText(reader, column))
  }
  return row
}

/** The text of a value that the server wrote, when it differs from the form of every engine. */
function writtenText(reader: PacketReader, column: ColumnPacket): string {
  const text = stringText(reader, column)
  switch (column.type) {
    case typeCode.tiny:
      return isBoolean(column) ? booleanText(text) : text
    case typeCode.float:
    case typeCode.double:
      return column.decimals < anyDecimals ? text : String(Number(text))
    default:
      return text
  }
}

function binaryText(reader: PacketReader, column: ColumnPacket): string {
  const isUnsigned = (column.flags & flag.unsigned) !== 0
  switch (column.type) {
    case typeCode.tiny: {
      const text = String(isUnsigned ? reader.int1() : reader.bytes(1).readInt8(0))
      return isBoolean(column) ? booleanText(text) : integerText(text, column)
    }
    case typeCode.year:
      // The servers read `0` as 2000.
      return pad(reader.int2(), 4)
    case typeCode.short: {
      const value = isUnsigned ? reader.int2() : reader.bytes(2).readInt16LE(0)
      return integerText(String(value), column)
    }
    case typeCode.long:
    case typeCode.medium: {
      const value = isUnsigned ? reader.int4() : reader.bytes(4).readInt32LE(0)
      return integerText(String(value), column)
    }
    case typeCode.longLong: {
      const bytes = reader.bytes(8)
      const value = isUnsigned ? bytes.readBigUInt64LE(0) : bytes.readBigInt64LE(0)
      return integerText(String(value), column)
    }
    case typeCode.float:
      return floatText(reader.bytes(4).readFloatLE(0), column, true)
    case typeCode.double:
      return floatText(reader.bytes(8).readDoubleLE(0), column, false)
    case typeCode.timestamp:
    case typeCode.date:
    case typeCode.dateTime:
      return dateText(reader, column)
    case typeCode.time:
      return timeText(reader, column)
    default:
      return stringText(reader, column)
  }
}

/** `t` and `f`, as for every engine. A `TINYINT(1)` can hold another number, which stays one. */
function booleanText(text: string): string {
  return text === "1" ? "t" : text === "0" ? "f" : text
}

/** The digits of a whole number, with the zeros that `ZEROFILL` puts before them. */
function integerText(digits: string, { length, flags }: ColumnPacket): string {
  return (flags & flag.zerofill) === 0 ? digits : digits.padStart(length, "0")
}

/** As many digits as needed to find the same number again, or the decimals that its type has. */
function floatText(value: number, column: ColumnPacket, isSingle: boolean): string {
  const text =
    column.decimals < anyDecimals
      ? value.toFixed(column.decimals)
      : isSingle
        ? singleText(value)
        : String(value)
  return (column.flags & flag.zerofill) === 0 ? text : text.padStart(column.length, "0")
}

/** The fewest digits that give the same `FLOAT`, which has at most 9. */
function singleText(value: number): string {
  for (let digits = 6; digits < 9; digits++) {
    const rounded = Number(value.toPrecision(digits))
    if (Math.fround(rounded) === value) {
      return String(rounded)
    }
  }
  return String(Number(value.toPrecision(9)))
}

/** The text of a value that comes after its length. */
function stringText(reader: PacketReader, column: ColumnPacket): string {
  const bytes = reader.lengthEncodedBytes()
  if (column.type === typeCode.bit) {
    const digits: string[] = []
    for (const byte of bytes) {
      digits.push(byte.toString(2).padStart(8, "0"))
    }
    return digits.join("").slice(-column.length)
  }
  return holdsBytes(column) ? `\\x${bytes.toString("hex")}` : bytes.toString("utf8")
}

function pad(value: number, length: number): string {
  return String(value).padStart(length, "0")
}

function fractionText(micros: number, decimals: number): string {
  // 31 is what an expression has when the number of its decimals is not known.
  const shown = Math.min(decimals, 6)
  return shown === 0 ? "" : `.${pad(micros, 6).slice(0, shown)}`
}

/** The parts at the end of a date are left out when they are all zero. */
function dateText(reader: PacketReader, column: ColumnPacket): string {
  const length = reader.int1()
  const date =
    length >= 4
      ? `${pad(reader.int2(), 4)}-${pad(reader.int1(), 2)}-${pad(reader.int1(), 2)}`
      : "0000-00-00"
  if (column.type === typeCode.date) {
    return date
  }
  const time = length >= 7 ? clockText(reader.int1(), reader) : "00:00:00"
  return `${date} ${time}${fractionText(length >= 11 ? reader.int4() : 0, column.decimals)}`
}

/** A time can be negative, and have more than 24 hours. */
function timeText(reader: PacketReader, column: ColumnPacket): string {
  const length = reader.int1()
  if (length === 0) {
    return `00:00:00${fractionText(0, column.decimals)}`
  }
  const sign = reader.int1() === 1 ? "-" : ""
  const days = reader.int4()
  const time = clockText(days * 24 + reader.int1(), reader)
  return `${sign}${time}${fractionText(length >= 12 ? reader.int4() : 0, column.decimals)}`
}

/** The hours, then the minutes and the seconds that come next. */
function clockText(hours: number, reader: PacketReader): string {
  const minutes = reader.int1()
  return `${pad(hours, 2)}:${pad(minutes, 2)}:${pad(reader.int1(), 2)}`
}
