// A prepared statement answers in binary. The rest of PostuiSQL works on text, so each value becomes
// the text that the same column has in the answer of a plain query.
import type { PacketReader } from "./bytes.ts"
import type { Column } from "./packets.ts"

const unsignedFlag = 0x20

function pad(value: number, length = 2): string {
  return String(value).padStart(length, "0")
}

function fraction(micros: number, decimals: number): string {
  // 31 is what an expression has whose number of decimals is not known.
  const shown = Math.min(decimals, 6)
  return shown === 0 ? "" : `.${pad(micros, 6).slice(0, shown)}`
}

function dateText(reader: PacketReader, column: Column): string {
  const length = reader.int1()
  const date =
    length >= 4
      ? `${pad(reader.int2(), 4)}-${pad(reader.int1())}-${pad(reader.int1())}`
      : "0000-00-00"
  if (column.type === 10) {
    return date
  }
  const time =
    length >= 7 ? `${pad(reader.int1())}:${pad(reader.int1())}:${pad(reader.int1())}` : "00:00:00"
  return `${date} ${time}${fraction(length >= 11 ? reader.int4() : 0, column.decimals)}`
}

function timeText(reader: PacketReader, column: Column): string {
  const length = reader.int1()
  if (length === 0) {
    return `00:00:00${fraction(0, column.decimals)}`
  }
  const sign = reader.int1() === 1 ? "-" : ""
  const hours = reader.int4() * 24 + reader.int1()
  const rest = `${pad(reader.int1())}:${pad(reader.int1())}`
  return `${sign}${pad(hours)}:${rest}${fraction(length >= 12 ? reader.int4() : 0, column.decimals)}`
}

/** The text of the next value of a binary row. */
export function binaryText(reader: PacketReader, column: Column): string {
  const isUnsigned = (column.flags & unsignedFlag) !== 0
  switch (column.type) {
    case 1:
      return String(isUnsigned ? reader.int1() : reader.bytes(1).readInt8(0))
    case 2:
    case 13:
      return String(isUnsigned ? reader.int2() : reader.bytes(2).readInt16LE(0))
    case 3:
    case 9:
      return String(isUnsigned ? reader.int4() : reader.bytes(4).readInt32LE(0))
    case 8: {
      const bytes = reader.bytes(8)
      return String(isUnsigned ? bytes.readBigUInt64LE(0) : bytes.readBigInt64LE(0))
    }
    case 4:
      // The shortest text that gives the same float: MySQL writes 6 digits.
      return String(Number(reader.bytes(4).readFloatLE(0).toPrecision(7)))
    case 5:
      return String(reader.bytes(8).readDoubleLE(0))
    case 7:
    case 10:
    case 12:
      return dateText(reader, column)
    case 11:
      return timeText(reader, column)
    default:
      return plainText(reader, column)
  }
}

/** The text of the next value of a row of a plain query. Bytes that are not text are in hexadecimal. */
export function plainText(reader: PacketReader, column: Column): string {
  const bytes = reader.lengthEncodedBytes()
  // Numbers, dates and JSON have the binary charset too, and are text.
  const holdsBytes = column.type === 15 || column.type === 16 || column.type >= 249
  return holdsBytes && column.charset === 63 ? `0x${bytes.toString("hex")}` : bytes.toString("utf8")
}
