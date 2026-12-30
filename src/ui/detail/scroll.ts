// The part of a long text that is in view in an overlay. Only the rows that were reached are laid
// out.
import type { ValueRow, ValueRows } from "./rows.ts"

/** What is in view. */
export interface ScrollView {
  /** The index of the first row in view. */
  readonly first: number
  readonly rows: readonly ValueRow[]
  /** How many rows there are, or null until the last one was laid out. */
  readonly count: number | null
}

/** A text up to that long is laid out as a whole, to tell how many rows it has. */
const short = 50_000

/** Rows laid out for the width of the screen, and where the user is in them. */
export class RowScroll {
  readonly #length: number
  readonly #rowsFor: (width: number) => ValueRows
  #rows: ValueRows | null = null
  #width = 0
  #first = 0
  /** How many rows there was room for when it was last drawn. */
  #page = 1

  /**
   * @param length how long the text is.
   * @param rowsFor lays it out for a width.
   */
  constructor(length: number, rowsFor: (width: number) => ValueRows) {
    this.#length = length
    this.#rowsFor = rowsFor
  }

  /** How many rows were laid out so far, which is what opening and scrolling cost. */
  get laidOut(): number {
    return this.#rows?.count ?? 0
  }

  /** Moves by a number of rows, as far as the first or the last page. */
  scroll(distance: number): void {
    this.goTo(this.#first + distance)
  }

  /** Moves by a number of pages. */
  scrollPages(pages: number): void {
    const step = Math.max(1, Math.floor(this.#page * Math.abs(pages)))
    this.scroll(pages < 0 ? -step : step)
  }

  /** Puts a row at the top, or shows the last page when it is on it. */
  goTo(index: number): void {
    const first = Math.max(0, index)
    const rows = this.#rows
    rows?.layOut(first + this.#page)
    this.#first = rows === null ? first : Math.min(first, Math.max(0, rows.count - this.#page))
  }

  /** Puts the start of a line at the top, as `goTo` does. */
  goToLine(line: number): void {
    this.goTo(this.#rows?.rowOf({ line, start: 0 }) ?? 0)
  }

  /** Fits the text in a place of that size. The same part stays in view when the width changes. */
  show(width: number, page: number): ScrollView {
    let rows = this.#rows
    if (rows === null || width !== this.#width) {
      const place = rows?.at(this.#first)?.place
      rows = this.#rowsFor(width)
      if (this.#length <= short) {
        rows.layOut(Number.POSITIVE_INFINITY)
      }
      this.#rows = rows
      this.#width = width
      this.#first = place === undefined || this.#first === 0 ? this.#first : rows.rowOf(place)
    }
    this.#page = Math.max(1, page)
    this.goTo(this.#first)
    // One more, to know whether this is the end.
    rows.layOut(this.#first + this.#page + 1)
    const shown: ValueRow[] = []
    for (let index = this.#first; index < this.#first + page; index++) {
      const row = rows.at(index)
      if (row === undefined) {
        break
      }
      shown.push(row)
    }
    return { first: this.#first, rows: shown, count: rows.complete ? rows.count : null }
  }
}
