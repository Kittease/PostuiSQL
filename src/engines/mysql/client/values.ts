// The text of the values, in the form that every engine of PostuiSQL gives them. A plain statement is
// answered in text, and a prepared one in binary: a value has the same text both ways, apart from some
// FLOAT and DOUBLE.
import type { Row, Value } from "../../../core/index.ts"
import { bytesType } from "../type-numbers.ts"
import type { PacketReader } from "./bytes.ts"
import type { ColumnPacket } from "./packets.ts"

/** The types of the protocol that are not only text. */
const code = {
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
  json: 245,
  firstBlob: 249,
} as const

const unsignedFlag = 0x20

/** The character set of what is not text. Numbers, dates and JSON have it too. */
const binaryCharset = 63

/** Whether a column holds bytes. MariaDB has types that are written as text, such as `uuid`. */
function holdsBytes({ type, charset, extendedType }: ColumnPacket): boolean {
  const isString = type === code.varchar || type >= code.firstBlob
  return isString && charset === binaryCharset && extendedType === ""
}

/** The number of the type of a column, as `Field.typeOid` and the catalog have it. */
export function typeNumber(column: ColumnPacket): number {
  // MariaDB stores JSON as a text, and only says what it is beside its type.
  if (column.extendedType === "json") {
    return code.json
  }
  return holdsBytes(column) ? bytesType(column.type) : column.type
}

/** Reads a row of a plain statement. */
export function readTextRow(reader: PacketReader, columns: readonly ColumnPacket[]): Row {
  const row: Value[] = []
  for (const column of columns) {
    if (reader.peek() === 0xfb) {
      reader.int1()
      row.push(null)
    } else {
      row.push(stringText(reader, column))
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

function binaryText(reader: PacketReader, column: ColumnPacket): string {
  const isUnsigned = (column.flags & unsignedFlag) !== 0
  switch (column.type) {
    case code.tiny:
      return String(isUnsigned ? reader.int1() : reader.bytes(1).readInt8(0))
    case code.short:
    case code.year:
      return String(isUnsigned ? reader.int2() : reader.bytes(2).readInt16LE(0))
    case code.long:
    case code.medium:
      return String(isUnsigned ? reader.int4() : reader.bytes(4).readInt32LE(0))
    case code.longLong: {
      const bytes = reader.bytes(8)
      return String(isUnsigned ? bytes.readBigUInt64LE(0) : bytes.readBigInt64LE(0))
    }
    case code.float:
      return String(Number(reader.bytes(4).readFloatLE(0).toPrecision(7)))
    case code.double:
      return String(reader.bytes(8).readDoubleLE(0))
    case code.timestamp:
    case code.date:
    case code.dateTime:
      return dateText(reader, column)
    case code.time:
      return timeText(reader, column)
    default:
      return stringText(reader, column)
  }
}

/** The text of a value that comes after its length. */
function stringText(reader: PacketReader, column: ColumnPacket): string {
  const bytes = reader.lengthEncodedBytes()
  if (column.type === code.bit) {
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
  if (column.type === code.date) {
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
