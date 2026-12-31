// A table that has the screen for itself: any of its rows and columns can be brought into view.
import { type Color, truncate, widthOf } from "tui"
import { type Area, put } from "../draw.ts"
import { formatNumber } from "./numbers.ts"
import { type TableColumn, type TableData, tableText } from "./table-data.ts"

const gap = 2
/** Columns of text are not wider than this while others are waiting for the room. */
const widestText = 40
/** The rows that are not for the result: the names of the columns, and what is in view. */
const otherRows = 2

/** Which part of a table is in view. The place is kept when the rows are read again. */
export class TableScroll {
  /** The first row in view, and the first column. */
  row = 0
  column = 0
  /** The furthest they can go. Only drawing knows it, as it depends on the room there is. */
  private lastRow = 0
  private lastColumn = 0
  /** How many rows there was room for when it was last drawn. */
  private page = 1
  /** The widest content seen in each column, so that they do not move while scrolling. */
  private widths: number[] = []
  private table: TableData | null = null

  /** Moves by a number of rows, as far as the first or the last page. */
  scroll(distance: number): void {
    this.goTo(this.row + distance)
  }

  /** Moves by a number of pages. */
  scrollPages(pages: number): void {
    const step = Math.max(1, Math.floor(this.page * Math.abs(pages)))
    this.scroll(pages < 0 ? -step : step)
  }

  /** Puts a row at the top, or shows the last page when it is on it. */
  goTo(index: number): void {
    this.row = Math.max(0, Math.min(index, this.lastRow))
  }

  /** Moves by a number of columns, until the last one is in view. */
  scrollColumns(distance: number): void {
    this.goToColumn(this.column + distance)
  }

  /** Puts a column on the left, or shows the last ones when it is one of them. */
  goToColumn(index: number): void {
    this.column = Math.max(0, Math.min(index, this.lastColumn))
  }

  /** Fits the table in a place of that size, and returns the widths of the columns in view. */
  show(table: TableData, columns: number, page: number): readonly number[] {
    if (table !== this.table) {
      this.table = table
      this.widths = table.columns.map(({ name }) => Math.max(1, widthOf(name)))
    }
    this.page = page
    this.lastRow = Math.max(0, table.rowCount - page)
    this.goTo(this.row)
    this.lastColumn = this.firstOfLast(table, columns)
    this.goToColumn(this.column)

    const wanted: number[] = []
    const widths: number[] = []
    let left = columns
    for (const [index, column] of table.columns.entries()) {
      if (index < this.column) {
        continue
      }
      const width = this.measure(column, index)
      const own = Math.min(wantedOf(column, width), columns)
      const needed = own + (widths.length === 0 ? 0 : gap)
      if (needed > left) {
        break
      }
      wanted.push(width)
      widths.push(own)
      left -= needed
    }
    // What is left over is for the texts that are cut, from the first one.
    return widths.map((width, index) => {
      const more = Math.max(0, Math.min(left, (wanted[index] ?? 0) - width))
      left -= more
      return width + more
    })
  }

  /** The first column to show for the last one to be in view. */
  private firstOfLast({ columns: all }: TableData, columns: number): number {
    let left = columns + gap
    for (let index = all.length - 1; index >= 0; index--) {
      const column = all[index]
      if (column !== undefined) {
        left -= Math.min(wantedOf(column, this.measure(column, index)), columns) + gap
        if (left < 0) {
          return index + 1
        }
      }
    }
    return 0
  }

  /** The width of the widest content of a column seen so far, those in view included. */
  private measure(column: TableColumn, index: number): number {
    const end = Math.min(this.row + this.page, this.table?.rowCount ?? 0)
    let width = this.widths[index] ?? 1
    for (let row = this.row; row < end; row++) {
      width = Math.max(width, widthOf(tableText(column, row) ?? "NULL"))
    }
    this.widths[index] = width
    return width
  }
}

/** The width that a column asks for. Numbers are not cut. */
function wantedOf({ numeric }: TableColumn, widest: number): number {
  return numeric ? widest : Math.min(widest, widestText)
}

/** Says which ones are in view: `rows 21-40 of 1,204`. */
function rangeOf(noun: string, first: number, shown: number, count: number): string {
  const from = formatNumber(first + 1, 0)
  return shown === 1
    ? `${noun} ${from} of ${formatNumber(count, 0)}`
    : `${noun}s ${from}-${formatNumber(first + shown, 0)} of ${formatNumber(count, 0)}`
}

/**
 * Draws the part of a table that `scroll` says, under the names of its columns. The last line says
 * what is in view. Returns false, and draws nothing, when not even one row fits.
 */
export function drawScrolledTable(area: Area, table: TableData, scroll: TableScroll): boolean {
  const { theme, rect } = area
  const page = rect.rows - otherRows
  if (page < 1 || rect.columns < 1) {
    return false
  }
  const widths = scroll.show(table, rect.columns, page)
  const { row: first, column: from } = scroll
  const shown = Math.min(page, table.rowCount - first)
  let left = 0
  for (const [index, width] of widths.entries()) {
    const column = table.columns[from + index]
    if (column === undefined) {
      break
    }
    const cell = (row: number, text: string, color: Color, bold: boolean) => {
      const cut = truncate(text, width)
      put(area, left + (column.numeric ? width - widthOf(cut) : 0), row, cut, { fg: color, bold })
    }
    cell(0, column.name, theme.text, true)
    for (let row = 0; row < shown; row++) {
      const text = tableText(column, first + row)
      cell(row + 1, text ?? "NULL", text === null ? theme.muted : theme.text, false)
    }
    left += width + gap
  }
  const parts = [rangeOf("row", first, shown, table.rowCount)]
  if (widths.length < table.columns.length) {
    parts.push(rangeOf("column", from, widths.length, table.columns.length))
  }
  put(area, 0, rect.rows - 1, truncate(parts.join(" · "), rect.columns), { fg: theme.muted })
  return true
}
