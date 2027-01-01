// The primitives of the MySQL protocol: little-endian numbers, and bytes that come after their length.
import { RefusedError } from "../../../core/index.ts"

/** What the server sent does not follow the protocol: the session cannot go on. */
export class ProtocolViolation extends Error {
  constructor(message: string) {
    super(message)
    this.name = "ProtocolViolation"
  }
}

/** Reads one packet from its start to its end. Throws a `ProtocolViolation` past the end. */
export class PacketReader {
  readonly #bytes: Buffer
  #at: number

  constructor(bytes: Buffer, at = 0) {
    this.#bytes = bytes
    this.#at = at
  }

  /** How many bytes are not read yet. */
  get left(): number {
    return this.#bytes.length - this.#at
  }

  int1(): number {
    return this.#bytes.readUInt8(this.#advance(1))
  }

  int2(): number {
    return this.#bytes.readUInt16LE(this.#advance(2))
  }

  int4(): number {
    return this.#bytes.readUInt32LE(this.#advance(4))
  }

  /** The next bytes, which are not copied. */
  bytes(length: number): Buffer {
    const start = this.#advance(length)
    return this.#bytes.subarray(start, start + length)
  }

  rest(): Buffer {
    return this.bytes(this.left)
  }

  /** Text that ends with a zero, or with the packet. */
  zeroText(): string {
    const end = this.#bytes.indexOf(0, this.#at)
    if (end === -1) {
      return this.rest().toString("utf8")
    }
    const text = this.bytes(end - this.#at).toString("utf8")
    this.#at += 1
    return text
  }

  /** A number of 1 to 9 bytes. It is exact up to 2^53, which no length or count reaches. */
  lengthEncoded(): number {
    const first = this.int1()
    switch (first) {
      case 0xfb:
      case 0xff:
        throw new ProtocolViolation("The server sent a length that means nothing.")
      case 0xfc:
        return this.int2()
      case 0xfd:
        return this.int2() + this.int1() * 0x10000
      case 0xfe: {
        const low = this.int4()
        return low + this.int4() * 0x100000000
      }
      default:
        return first
    }
  }

  lengthEncodedBytes(): Buffer {
    return this.bytes(this.lengthEncoded())
  }

  lengthEncodedText(): string {
    return this.lengthEncodedBytes().toString("utf8")
  }

  /** The next byte, which stays to be read, or -1 at the end. */
  peek(): number {
    return this.left === 0 ? -1 : this.#bytes.readUInt8(this.#at)
  }

  /** Goes past `length` bytes, and returns where they start. */
  #advance(length: number): number {
    if (length > this.left) {
      throw new ProtocolViolation("The server sent a message that is cut.")
    }
    const start = this.#at
    this.#at += length
    return start
  }
}

export function int4(value: number): Buffer {
  const bytes = Buffer.alloc(4)
  bytes.writeUInt32LE(value, 0)
  return bytes
}

/** Text that the server reads up to a zero, so it cannot have one. */
export function zeroText(text: string): Buffer {
  if (text.includes("\0")) {
    throw new RefusedError(
      "The names of the user and of the database cannot have a zero character. Remove it, then connect again.",
    )
  }
  return Buffer.from(`${text}\0`, "utf8")
}

/** Bytes after their length. */
export function lengthEncodedBytes(bytes: Buffer): Buffer {
  const length = bytes.length
  if (length < 0xfb) {
    return Buffer.concat([Buffer.from([length]), bytes])
  }
  if (length < 0x10000) {
    return Buffer.concat([Buffer.from([0xfc]), int4(length).subarray(0, 2), bytes])
  }
  if (length < 0x1000000) {
    return Buffer.concat([Buffer.from([0xfd]), int4(length).subarray(0, 3), bytes])
  }
  return Buffer.concat([Buffer.from([0xfe]), int4(length), int4(0), bytes])
}

/** A copy with the bytes in the other order: scriptc 0.6.0 does not compile `Buffer.reverse`. */
export function reversed(bytes: Buffer): Buffer {
  const result = Buffer.alloc(bytes.length)
  for (let at = 0; at < bytes.length; at++) {
    result.writeUInt8(bytes.readUInt8(bytes.length - 1 - at), at)
  }
  return result
}

/** The bytes of `left` changed by those of `right`, which is repeated when it is shorter. */
export function xor(left: Buffer, right: Buffer): Buffer {
  const result = Buffer.alloc(left.length)
  for (let at = 0; at < left.length; at++) {
    result.writeUInt8(left.readUInt8(at) ^ right.readUInt8(at % right.length), at)
  }
  return result
}
