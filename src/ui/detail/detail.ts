// The state of the overlay that shows the whole value of a cell. It keeps the value as the server
// sent it, and lays out what is in view.
import { type Value, visible } from "../../core/index.ts"
import { formatSize } from "../grid/cells.ts"
import type { GridColumn } from "../grid/columns.ts"
import { byteCount, HexRows, isHex } from "./hex.ts"
import { JsonLines } from "./json.ts"
import { TextLines } from "./lines.ts"
import { type ValueRows, WrappedRows } from "./rows.ts"
import { RowScroll, type ScrollView } from "./scroll.ts"

/** The name of the overlay in the contexts of the keymap. */
export const detailComponent = "detail"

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
  readonly #scroll: RowScroll

  constructor(column: GridColumn, value: Value) {
    const name = visible(column.name)
    const binary = column.kind === "bytea" && value !== null && isHex(value)
    this.title = binary ? `${name} · ${formatSize(byteCount(value))}` : name
    this.value = value
    this.message = messageOf(column, value)
    this.#scroll = new RowScroll(value?.length ?? 0, (width) => rowsOf(column, value ?? "", width))
  }

  /** How many rows were laid out so far, which is what opening and scrolling cost. */
  get laidOut(): number {
    return this.#scroll.laidOut
  }

  /** Moves by a number of rows, as far as the first or the last page. */
  scroll(distance: number): void {
    this.#scroll.scroll(distance)
  }

  /** Moves by a number of pages. */
  scrollPages(pages: number): void {
    this.#scroll.scrollPages(pages)
  }

  /** Puts a row at the top, or shows the last page when it is on it. */
  goTo(index: number): void {
    this.#scroll.goTo(index)
  }

  /** Fits the value in a place of that size. The same part stays in view when the width changes. */
  show(width: number, page: number): ScrollView {
    return this.message === null ? this.#scroll.show(width, page) : { first: 0, rows: [], count: 0 }
  }
}
