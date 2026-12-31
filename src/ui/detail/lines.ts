// The lines of a value, before they are cut to the width of the screen. They are read one after
// the other, so that opening a long value only costs its first ones.
import { visible } from "../../core/index.ts"

/** What a part of a value is, which decides its colour. */
export type Tone =
  | "plain"
  | "key"
  | "string"
  | "number"
  | "word"
  | "function"
  | "faded"
  | "success"
  | "warning"
  | "error"
  // What shows a level without being a sentence keeps its colour, even a weak one.
  | "success-mark"
  | "warning-mark"
  | "error-mark"

/** A part of a line in one colour. It has no control character. */
export interface Span {
  readonly text: string
  readonly tone: Tone
}

/** A line as the value has it, or as it is laid out for reading. */
export interface Line {
  /** The empty columns before it. */
  readonly indent: number
  /** The empty columns before its other rows, when it needs several. */
  readonly hanging: number
  readonly spans: readonly Span[]
}

/** Gives the lines of a value in order, then null. */
export interface LineReader {
  next: () => Line | null
}

/** A tab is always that wide: it separates, but does not align. */
export const tab = "    "

/** Reads the lines of a text. Control characters other than line ends and tabs are escapes. */
export class TextLines implements LineReader {
  readonly #text: string
  /** Where the next line starts, or -1 after the last one. */
  #at = 0

  constructor(text: string) {
    this.#text = text
  }

  next(): Line | null {
    if (this.#at < 0) {
      return null
    }
    const found = this.#text.indexOf("\n", this.#at)
    const end = found < 0 ? this.#text.length : found
    const windows = found > this.#at && this.#text.charAt(found - 1) === "\r"
    const line = this.#text.slice(this.#at, windows ? end - 1 : end)
    this.#at = found < 0 ? -1 : found + 1
    const text = visible(line.replaceAll("\t", tab))
    return { indent: 0, hanging: 0, spans: text === "" ? [] : [{ text, tone: "plain" }] }
  }
}
