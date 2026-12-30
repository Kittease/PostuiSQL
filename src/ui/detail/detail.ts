// The state of the overlay that shows the whole value of a cell. It keeps the value as the server
// sent it, and lays out what is in view.
import { type Value, visible } from "../../core/index.ts"
import { formatSize } from "../grid/cells.ts"
import type { GridColumn } from "../grid/columns.ts"
import { byteCount, HexRows, isHex } from "./hex.ts"
import { JsonLines } from "./json.ts"
import { TextLines } from "./lines.ts"
import { type ValueRow, type ValueRows, WrappedRows } from "./rows.ts"

/** The name of the overlay in the contexts of the keymap. */
export const detailComponent = "detail"

/** A value up to that long is laid out as a whole, to tell how many rows it has. */
const short = 50_000

/** What is in view of a value. */
export interface DetailView {
  /** The index of the first row in view. */
  readonly first: number
  readonly rows: readonly ValueRow[]
  /** How many rows there are, or null until the last one was laid out. */
  readonly count: number | null
}

function rowsOf(column: GridColumn, value: string, width: number): ValueRows {
  if (column.kind === "bytea" && isHex(value)) {
    return new HexRows(value, width)
  }
  if (column.kind === "json") {
    return new WrappedRows(new JsonLines(value), width)
  }
  const isBoolean = column.kind === "boolean" && (value === "t" || value === "f")
  const text = isBoolean ? (value === "t" ? "true" : "false") : value
  return new WrappedRows(new TextLines(text), width)
}

/** A sentence in place of a value that would look like nothing, or null. */
function messageOf(column: GridColumn, value: Value): string | null {
  if (value === null) {
    return "This value is NULL."
  }
  if (value === "") {
    return "This value is an empty text."
  }
  return column.kind === "bytea" && isHex(value) && byteCount(value) === 0
    ? "This value has no bytes."
    : null
}

/** A value open over the panels. `drawDetail` draws it. */
export class Detail {
  /** The column it comes from, and the size of binary data. */
  readonly title: string
  /** What the server sent. This is what is copied. */
  readonly value: Value
  /** Shown in place of a value that would look like nothing. */
  readonly message: string | null
  readonly #column: GridColumn
  #rows: ValueRows | null = null
  #width = 0
  #first = 0
  /** How many rows there was room for when it was last drawn. */
  #page = 1

  constructor(column: GridColumn, value: Value) {
    const name = visible(column.name)
    const binary = column.kind === "bytea" && value !== null && isHex(value)
    this.title = binary ? `${name} · ${formatSize(byteCount(value))}` : name
    this.value = value
    this.message = messageOf(column, value)
    this.#column = column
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

  /** Fits the value in a place of that size. The same part stays in view when the width changes. */
  show(width: number, page: number): DetailView {
    const { value } = this
    if (value === null || this.message !== null) {
      return { first: 0, rows: [], count: 0 }
    }
    let rows = this.#rows
    if (rows === null || width !== this.#width) {
      const place = rows?.at(this.#first)?.place
      rows = rowsOf(this.#column, value, width)
      if (value.length <= short) {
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
