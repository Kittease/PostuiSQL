// Lays out JSON for reading, one value or bracket on each line. The text is never parsed: numbers
// keep all their digits, repeated keys stay, and only the spaces between the parts change.
import { visible } from "../../core/index.ts"
import type { Line, LineReader, Span, Tone } from "./lines.ts"

/** The columns that each level moves to the right. */
const step = 2

/** Reads the lines of a JSON value. Text that is not JSON gives lines too, never an error. */
export class JsonLines implements LineReader {
  readonly #text: string
  #at = 0
  #depth = 0

  constructor(text: string) {
    this.#text = text
  }

  next(): Line | null {
    let first = this.#peek()
    if (first === "") {
      return null
    }
    const spans: Span[] = []
    if (first === "}" || first === "]") {
      this.#depth = Math.max(0, this.#depth - 1)
      const depth = this.#depth
      this.#at++
      return this.#line(depth, [{ text: first + this.#comma(), tone: "faded" }])
    }
    const depth = this.#depth
    if (first === '"') {
      const text = this.#string()
      if (this.#peek() !== ":") {
        spans.push(spanOf(text, "string"))
        return this.#ended(depth, spans)
      }
      this.#at++
      spans.push(spanOf(text, "key"), { text: ": ", tone: "faded" })
      first = this.#peek()
      if (first === '"') {
        spans.push(spanOf(this.#string(), "string"))
        return this.#ended(depth, spans)
      }
    }
    if (first === "{" || first === "[") {
      this.#at++
      const close = first === "{" ? "}" : "]"
      if (this.#peek() === close) {
        this.#at++
        spans.push({ text: first + close + this.#comma(), tone: "faded" })
      } else {
        this.#depth++
        spans.push({ text: first, tone: "faded" })
      }
      return this.#line(depth, spans)
    }
    const word = this.#word()
    if (word !== "") {
      spans.push(spanOf(word, /^[-\d]/.test(word) ? "number" : "word"))
    }
    return this.#ended(depth, spans)
  }

  #line(depth: number, spans: readonly Span[]): Line {
    return { indent: depth * step, hanging: (depth + 1) * step, spans }
  }

  /** The line of a value that is complete, with the comma that may follow. */
  #ended(depth: number, spans: Span[]): Line {
    const comma = this.#comma()
    if (comma !== "") {
      spans.push({ text: comma, tone: "faded" })
    }
    return this.#line(depth, spans)
  }

  /** Skips spaces, and gives the character that follows, or an empty string at the end. */
  #peek(): string {
    while (this.#at < this.#text.length && " \t\r\n".includes(this.#text.charAt(this.#at))) {
      this.#at++
    }
    return this.#text.charAt(this.#at)
  }

  #comma(): string {
    if (this.#peek() !== ",") {
      return ""
    }
    this.#at++
    return ","
  }

  /** Reads a string, quotes included. */
  #string(): string {
    const start = this.#at
    this.#at++
    while (this.#at < this.#text.length) {
      const character = this.#text.charAt(this.#at)
      this.#at += character === "\\" ? 2 : 1
      if (character === '"') {
        break
      }
    }
    this.#at = Math.min(this.#at, this.#text.length)
    return this.#text.slice(start, this.#at)
  }

  /** Reads a number, `true`, `false`, `null`, or whatever stands in their place. */
  #word(): string {
    const start = this.#at
    // A misplaced colon is read as a word, or reading would not go on.
    do {
      this.#at++
    } while (
      this.#at < this.#text.length &&
      !' \t\r\n,:"{}[]'.includes(this.#text.charAt(this.#at))
    )
    return this.#text.slice(start, this.#at)
  }
}

function spanOf(text: string, tone: Tone): Span {
  return { text: visible(text), tone }
}
