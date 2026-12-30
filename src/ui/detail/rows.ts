// The rows of a value on the screen: its lines, cut to a width. They are laid out from the start
// and only as far as they are needed.
import { clusterAt, clusterEnd, clusterWidth, widthOf } from "tui"
import type { Line, LineReader, Span } from "./lines.ts"

/** A place in a value that stays the same when the width changes. */
export interface Place {
  readonly line: number
  /** How far in the line, in characters. In binary data, the bytes before it. */
  readonly start: number
}

/** A row of the screen. */
export interface ValueRow {
  readonly indent: number
  readonly spans: readonly Span[]
  /** Where it starts in the value. */
  readonly place: Place
}

/** The rows of a value at one width. */
export interface ValueRows {
  /** How many rows are laid out. */
  readonly count: number
  /** Whether these are all the rows. */
  readonly complete: boolean
  /** Lays out the first rows, up to that many. */
  layOut: (count: number) => void
  /** A row that is laid out. */
  at: (index: number) => ValueRow | undefined
  /** The row that shows a place. Lays out the rows before it. */
  rowOf: (place: Place) => number
}

/** Text that takes one column for each character. */
const simple = /^[ -~]*$/

/** The index after the last character that fits in `room` columns, from the index `from`. */
function fit(text: string, from: number, room: number): number {
  // One more character is looked at: a mark there would belong to the last one that fits.
  if (simple.test(text.slice(from, from + room + 1))) {
    return Math.min(from + room, text.length)
  }
  let end = from
  let used = 0
  while (end < text.length) {
    const cluster = clusterAt(text, end)
    used += clusterWidth(cluster)
    if (used > room) {
      break
    }
    end = clusterEnd(cluster)
  }
  return end
}

/** Moves the end of a row that cuts a word back to the start of the word, if it is on the row. */
function backToWord(text: string, from: number, end: number): number {
  if (end >= text.length || end === from) {
    return end
  }
  if (text.charAt(end) === " ") {
    // The space between two rows is not drawn.
    return end + 1
  }
  const row = text.slice(from, end)
  const space = row.lastIndexOf(" ")
  return row.slice(0, space + 1).trim() === "" ? end : from + space + 1
}

/** The lines of a reader, on as many rows as they need. A row ends after a word where it can. */
export class WrappedRows implements ValueRows {
  readonly #reader: LineReader
  readonly #width: number
  readonly #rows: ValueRow[] = []
  #complete = false
  /** The line being cut, or null before the next one is read. */
  #line: Line | null = null
  #lineNumber = -1
  /** Where the next row starts: a span of the line, and an index in its text. */
  #span = 0
  #index = 0
  /** The characters of the line before the next row. */
  #passed = 0

  constructor(reader: LineReader, width: number) {
    this.#reader = reader
    this.#width = Math.max(1, width)
  }

  get count(): number {
    return this.#rows.length
  }

  get complete(): boolean {
    return this.#complete
  }

  layOut(count: number): void {
    while (!this.#complete && this.#rows.length < count) {
      this.#addRow()
    }
  }

  at(index: number): ValueRow | undefined {
    return index < 0 || index >= this.#rows.length ? undefined : this.#rows[index]
  }

  rowOf(place: Place): number {
    const isAfter = (row: ValueRow | undefined) =>
      row !== undefined &&
      (row.place.line > place.line ||
        (row.place.line === place.line && row.place.start > place.start))
    while (!this.#complete && !isAfter(this.#rows.at(-1))) {
      this.#addRow()
    }
    let low = 0
    let high = this.#rows.length
    while (low < high) {
      const middle = (low + high) >> 1
      if (isAfter(this.#rows[middle])) {
        high = middle
      } else {
        low = middle + 1
      }
    }
    return Math.max(0, low - 1)
  }

  /** Lays out one more row, or finds that there is none. */
  #addRow(): void {
    if (this.#line === null) {
      this.#line = this.#reader.next()
      this.#lineNumber++
      this.#span = 0
      this.#index = 0
      this.#passed = 0
    }
    const line = this.#line
    if (line === null) {
      this.#complete = true
      return
    }
    // Deep levels leave at least half of the width to the text.
    const wanted = this.#passed === 0 ? line.indent : line.hanging
    const indent = Math.min(wanted, this.#width >> 1)
    const place: Place = { line: this.#lineNumber, start: this.#passed }
    this.#rows.push({ indent, spans: this.#takeSpans(line, this.#width - indent), place })
    if (this.#span >= line.spans.length) {
      this.#line = null
    }
  }

  /** Takes what fits in a row from the rest of the line. */
  #takeSpans(line: Line, width: number): Span[] {
    const taken: Span[] = []
    const first = this.#span
    const start = this.#index
    let room = width
    while (this.#span < line.spans.length) {
      const span = line.spans[this.#span]
      if (span === undefined) {
        break
      }
      const { text, tone } = span
      let end = backToWord(text, this.#index, fit(text, this.#index, room))
      if (end === this.#index && taken.length === 0) {
        // A character wider than the row is cut, or no row would ever have it.
        end = clusterEnd(clusterAt(text, end))
      } else if (end === this.#index && text.charAt(end) === " ") {
        // As in `backToWord`: the space that ends a full row is not drawn.
        end++
      }
      if (end > this.#index) {
        const part = text.slice(this.#index, end)
        taken.push({ text: part, tone })
        this.#passed += part.length
        room = Math.max(0, room - widthOf(part))
        this.#index = end
      }
      if (end < text.length) {
        break
      }
      this.#span++
      this.#index = 0
    }
    return this.#keepWords(line, taken, width, first, start)
  }

  /**
   * Gives back the word that the end of a row cuts, when it started in an earlier span and fits in
   * the next row. `first` and `start` are the span and the index where the row starts.
   */
  #keepWords(line: Line, taken: Span[], width: number, first: number, start: number): Span[] {
    const rest = line.spans[this.#span]?.text.slice(this.#index) ?? ""
    if (rest === "" || rest.startsWith(" ") || (taken.at(-1)?.text.endsWith(" ") ?? true)) {
      return taken
    }
    let last = taken.length - 1
    let word = ""
    while (last >= 0 && !(taken[last]?.text ?? "").includes(" ")) {
      word = (taken[last]?.text ?? "") + word
      last--
    }
    const span = taken[last]
    if (span === undefined) {
      return taken
    }
    const end = span.text.lastIndexOf(" ") + 1
    word = span.text.slice(end) + word
    const isIndent = last === 0 && span.text.slice(0, end).trim() === ""
    if (isIndent || widthOf(word + (/^[^ ]*/.exec(rest)?.[0] ?? "")) > width) {
      return taken
    }
    this.#passed -= word.length
    this.#span = first + last
    this.#index = (last === 0 ? start : 0) + end
    if (this.#index >= (line.spans[this.#span]?.text.length ?? 0)) {
      this.#span++
      this.#index = 0
    }
    return [...taken.slice(0, last), { text: span.text.slice(0, end), tone: span.tone }]
  }
}
