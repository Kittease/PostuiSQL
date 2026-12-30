// The screen that a terminal would show for what a program writes: enough of one to read what the
// interface draws through the console of Windows, which rewrites the sequences of the program.
import { widthOf } from "tui"

/** One sequence, or one character. The last forms are sequences whose end has not come yet. */
const token =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: the control characters are the subject.
  /\x1b\[([<=>?]?)([0-9;:]*)([ -/]*)([@-~])|\x1b[\]P_^X][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[ -/]+[0-~]|\x1b[0-OQ-WYZ\\`-~]|(\x1b[\s\S]*$)|([\s\S])/gu

/** A screen in memory. */
export class Screen {
  #columns: number
  #rows: number
  #cells: string[][] = []
  #x = 0
  #y = 0
  #saved: readonly [number, number] = [0, 0]
  #rest = ""
  /** The private modes that are on, such as 1049 for the alternate screen. */
  readonly modes = new Set<number>()
  /** The sequences that were not understood, for a test that fails to print them. */
  readonly unknown = new Set<string>()
  readonly #answer: (text: string) => void

  /** @param answer is given what a terminal replies when it is asked what it is. */
  constructor(columns: number, rows: number, answer: (text: string) => void = () => {}) {
    this.#columns = columns
    this.#rows = rows
    this.#answer = answer
    this.#cells = Array.from({ length: rows }, () => this.#blank())
  }

  #blank(): string[] {
    return new Array<string>(this.#columns).fill(" ")
  }

  resize(columns: number, rows: number): void {
    const old = this.#cells
    this.#columns = columns
    this.#rows = rows
    this.#cells = Array.from({ length: rows }, (_, y) =>
      this.#blank().map((blank, x) => old[y]?.[x] ?? blank),
    )
    this.#x = Math.min(this.#x, columns - 1)
    this.#y = Math.min(this.#y, rows - 1)
  }

  /** The text, one line per row, without the spaces at the end of lines. */
  text(): string {
    return this.#cells.map((row) => row.join("").trimEnd()).join("\n")
  }

  write(chunk: string): void {
    const input = this.#rest + chunk
    this.#rest = ""
    for (const match of input.matchAll(token)) {
      const [all, mark, params, between, final, unfinished, character] = match
      if (unfinished !== undefined) {
        this.#rest = unfinished
      } else if (character !== undefined) {
        this.#put(character)
      } else if (final !== undefined) {
        this.#control(all, `${mark ?? ""}${between ?? ""}${final}`, params ?? "")
      } else if (all === "\x1b7") {
        this.#saved = [this.#x, this.#y]
      } else if (all === "\x1b8") {
        this.#moveTo(...this.#saved)
      }
    }
  }

  #moveTo(x: number, y: number): void {
    this.#x = Math.max(0, Math.min(this.#columns - 1, x))
    this.#y = Math.max(0, Math.min(this.#rows - 1, y))
  }

  #lineFeed(): void {
    if (this.#y < this.#rows - 1) {
      this.#y++
    } else {
      this.#cells.shift()
      this.#cells.push(this.#blank())
    }
  }

  #put(character: string): void {
    if (character === "\r") {
      this.#x = 0
    } else if (character === "\n") {
      this.#lineFeed()
    } else if (character === "\b") {
      this.#x = Math.max(0, this.#x - 1)
    } else if (character === "\t") {
      this.#x = Math.min(this.#columns - 1, (Math.floor(this.#x / 8) + 1) * 8)
    } else if (character >= " " && character !== "\x7f") {
      const width = widthOf(character)
      if (width === 0) {
        return
      }
      if (this.#x + width > this.#columns) {
        this.#x = 0
        this.#lineFeed()
      }
      const row = this.#cells[this.#y]
      row?.splice(this.#x, width, character, ...new Array<string>(width - 1).fill(""))
      this.#x += width
    }
  }

  #erase(y: number, from: number, to: number): void {
    this.#cells[y]?.fill(" ", Math.max(0, from), Math.max(0, to))
  }

  #control(all: string, name: string, params: string): void {
    const numbers = params.split(";").map((each) => Number.parseInt(each, 10) || 0)
    const first = numbers[0] ?? 0
    const count = Math.max(1, first)
    switch (name) {
      case "H":
      case "f":
        this.#moveTo(Math.max(1, numbers[1] ?? 1) - 1, count - 1)
        break
      case "A":
        this.#moveTo(this.#x, this.#y - count)
        break
      case "B":
        this.#moveTo(this.#x, this.#y + count)
        break
      case "C":
        this.#moveTo(this.#x + count, this.#y)
        break
      case "D":
        this.#moveTo(this.#x - count, this.#y)
        break
      case "G":
        this.#moveTo(count - 1, this.#y)
        break
      case "d":
        this.#moveTo(this.#x, count - 1)
        break
      case "X":
        this.#erase(this.#y, this.#x, this.#x + count)
        break
      case "K":
        this.#erase(this.#y, first === 0 ? this.#x : 0, first === 1 ? this.#x + 1 : this.#columns)
        break
      case "J":
        for (let y = 0; y < this.#rows; y++) {
          if (first >= 2 || (first === 0 ? y > this.#y : y < this.#y)) {
            this.#erase(y, 0, this.#columns)
          } else if (y === this.#y) {
            this.#erase(y, first === 0 ? this.#x : 0, first === 0 ? this.#columns : this.#x + 1)
          }
        }
        break
      case "?h":
        for (const mode of numbers) {
          this.modes.add(mode)
        }
        break
      case "?l":
        for (const mode of numbers) {
          this.modes.delete(mode)
        }
        break
      case "c":
        this.#answer("\x1b[?61;4;6;7;14;21;22;23;24;28;32;42c")
        break
      case "n":
        if (first === 6) {
          this.#answer(`\x1b[${this.#y + 1};${this.#x + 1}R`)
        }
        break
      case "m":
      case "t":
      case " q":
      case ">u":
      case "<u":
      case "?u":
        break
      default:
        this.unknown.add(JSON.stringify(all))
    }
  }
}
