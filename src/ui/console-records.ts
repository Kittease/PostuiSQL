// The text of the keys that the console of Windows gives as records (`INPUT_RECORD`).

/** The bytes of one record. */
export const recordSize = 20

const keyEvent = 1
const altKey = 0x12
const spaceKey = 0x20
const twoKey = 0x32

function word(bytes: Uint8Array, at: number): number {
  return (bytes[at] ?? 0) | ((bytes[at + 1] ?? 0) << 8)
}

/**
 * Turns records into the text that a terminal of another system would have sent. The console writes
 * a key without a character, such as an arrow, as one record for each character of its sequence.
 */
export class ConsoleRecords {
  /** The first half of a character that two records share, when the second has not come yet. */
  #half = ""

  /** The text of the first `count` records. Those of keys going up, or of the window, have none. */
  read(records: Uint8Array, count: number): string {
    let text = this.#half
    this.#half = ""
    for (let index = 0; index < count; index++) {
      const at = index * recordSize
      if (word(records, at) !== keyEvent) {
        continue
      }
      const down = word(records, at + 4) !== 0
      const key = word(records, at + 10)
      const unit = word(records, at + 14)
      // A character typed by its number, or pasted by an old console, comes when Alt goes up.
      if (!down && !(key === altKey && unit !== 0)) {
        continue
      }
      // Without a character, it is a key such as Shift, unless it is Ctrl+Space, which is a zero.
      if (unit === 0 && key !== 0 && key !== spaceKey && key !== twoKey) {
        continue
      }
      text += String.fromCharCode(unit).repeat(Math.max(1, word(records, at + 8)))
    }
    const last = text.length === 0 ? 0 : text.charCodeAt(text.length - 1)
    if (last >= 0xd800 && last <= 0xdbff) {
      this.#half = text.slice(-1)
      return text.slice(0, -1)
    }
    return text
  }
}
