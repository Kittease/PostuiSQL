// The primitives of the MySQL protocol: little-endian numbers and strings with their length.

/** Reads one packet from its start to its end. */
export class PacketReader {
  readonly #bytes: Buffer
  #at: number

  constructor(bytes: Buffer, at = 0) {
    this.#bytes = bytes
    this.#at = at
  }

  get left(): number {
    return this.#bytes.length - this.#at
  }

  int1(): number {
    const value = this.#bytes.readUInt8(this.#at)
    this.#at += 1
    return value
  }

  int2(): number {
    const value = this.#bytes.readUInt16LE(this.#at)
    this.#at += 2
    return value
  }

  int4(): number {
    const value = this.#bytes.readUInt32LE(this.#at)
    this.#at += 4
    return value
  }

  bytes(length: number): Buffer {
    if (length > this.left) {
      throw new Error(`A packet ends ${length - this.left} bytes too early.`)
    }
    const value = this.#bytes.subarray(this.#at, this.#at + length)
    this.#at += length
    return value
  }

  rest(): Buffer {
    return this.bytes(this.left)
  }

  /** Text that ends with a zero, or with the packet. */
  zeroText(): string {
    const end = this.#bytes.indexOf(0, this.#at)
    const text = this.bytes((end === -1 ? this.#bytes.length : end) - this.#at).toString("utf8")
    if (end !== -1) {
      this.#at += 1
    }
    return text
  }

  /** A number of 1 to 9 bytes. Exact up to 2^53, which no length or count of this spike reaches. */
  lengthEncoded(): number {
    const first = this.int1()
    if (first < 0xfb) {
      return first
    }
    if (first === 0xfc) {
      return this.int2()
    }
    if (first === 0xfd) {
      return this.int2() + this.int1() * 0x10000
    }
    const low = this.int4()
    return low + this.int4() * 0x100000000
  }

  lengthEncodedBytes(): Buffer {
    return this.bytes(this.lengthEncoded())
  }

  lengthEncodedText(): string {
    return this.lengthEncodedBytes().toString("utf8")
  }

  /** The next byte, which stays to be read. */
  peek(): number {
    return this.#bytes.readUInt8(this.#at)
  }
}

export function int2(value: number): Buffer {
  const bytes = Buffer.alloc(2)
  bytes.writeUInt16LE(value, 0)
  return bytes
}

export function int4(value: number): Buffer {
  const bytes = Buffer.alloc(4)
  bytes.writeUInt32LE(value, 0)
  return bytes
}

export function zeroText(text: string): Buffer {
  return Buffer.from(`${text}\0`, "utf8")
}

export function lengthEncodedBytes(bytes: Buffer): Buffer {
  const length = bytes.length
  if (length < 0xfb) {
    return Buffer.concat([Buffer.from([length]), bytes])
  }
  if (length < 0x10000) {
    return Buffer.concat([Buffer.from([0xfc]), int2(length), bytes])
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
