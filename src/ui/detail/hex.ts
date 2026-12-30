// Shows binary data as hexadecimal: the offset, the bytes, and the characters they would be.
import type { Place, ValueRow, ValueRows } from "./rows.ts"

/** The bytes of a row, the most that fits first. */
const rowSizes = [16, 8, 4] as const

/** The empty columns between the offset, the bytes and the characters. */
const gap = "  "

/** Whether the text of a `bytea` is in the hexadecimal format, the one our connections ask for. */
export function isHex(value: string): boolean {
  return value.startsWith("\\x")
}

/** How many bytes a `bytea` in the hexadecimal format has. */
export function byteCount(value: string): number {
  return Math.floor((value.length - 2) / 2)
}

/** The digits of the offsets: an even number, four at least. */
function offsetDigits(size: number): number {
  const { length } = Math.max(0, size - 1).toString(16)
  return Math.max(4, length + (length % 2))
}

/** The rows of a `bytea`. Each one is made when it is drawn, so the size costs nothing. */
export class HexRows implements ValueRows {
  readonly complete = true
  readonly count: number
  /** How many bytes a row shows. */
  readonly #bytes: number
  readonly #digits: number
  readonly #value: string

  /** `value` is what the server sent, with its `\x`. */
  constructor(value: string, width: number) {
    const size = byteCount(value)
    const digits = offsetDigits(size)
    // Two digits, a space and a character for each byte, without the last space.
    const fits = (bytes: number) => digits + 2 * gap.length + 4 * bytes - 1 <= width
    this.#value = value
    this.#digits = digits
    this.#bytes = rowSizes.find(fits) ?? rowSizes[rowSizes.length - 1] ?? 4
    this.count = Math.ceil(size / this.#bytes)
  }

  layOut(): void {}

  at(index: number): ValueRow | undefined {
    if (index < 0 || index >= this.count) {
      return undefined
    }
    const start = index * this.#bytes
    const digits = this.#value.slice(2 + 2 * start, 2 + 2 * (start + this.#bytes))
    const bytes: string[] = []
    let characters = ""
    for (let at = 0; at < digits.length; at += 2) {
      const byte = digits.slice(at, at + 2)
      const code = Number.parseInt(byte, 16)
      bytes.push(byte)
      characters += code >= 0x20 && code <= 0x7e ? String.fromCharCode(code) : "."
    }
    const offset = start.toString(16).padStart(this.#digits, "0")
    const place: Place = { line: 0, start }
    return {
      indent: 0,
      spans: [
        { text: offset + gap, tone: "faded" },
        { text: bytes.join(" ").padEnd(3 * this.#bytes - 1) + gap, tone: "plain" },
        { text: characters, tone: "string" },
      ],
      place,
    }
  }

  rowOf(place: Place): number {
    return Math.max(0, Math.min(Math.floor(place.start / this.#bytes), this.count - 1))
  }
}
