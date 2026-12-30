// The state of a grid: its columns, the rows in memory, the cell under the cursor, and what is in
// view. It knows nothing of where the rows come from, besides the `DataSource` it reads.
import { type DataSource, defaultSettings, type Row } from "../../core/index.ts"
import type { RowMark } from "../queue/projection.ts"
import type { Theme } from "../theme.ts"
import { type CellLook, type CellRenderer, cellRenderer, cellWidth } from "./cells.ts"
import {
  fitColumns,
  type GridColumn,
  headerWidth,
  maxColumnWidth,
  type PlacedColumn,
} from "./columns.ts"
import { LoadedRows, type RunEffect } from "./rows.ts"
import { RowSearch } from "./search.ts"

/** What the gutter shows for a row. */
export interface RowGutter {
  /** What the queue does to the row. */
  readonly mark: RowMark | null
  /** Whether the row is selected. */
  readonly selected: boolean
}

/** What a grid is made of. */
export interface GridOptions {
  readonly source: DataSource
  /** One for each field of the source, in the same order. */
  readonly columns: readonly GridColumn[]
  /** How many rows are read at a time. */
  readonly windowSize: number
  /** Runs the requests to the source: pass `App.run`. */
  readonly run: RunEffect
  /** Draws the values. Without it, by the kind of their column, with the default text for NULL. */
  readonly cell?: CellRenderer
  /** Tells what to show in the gutter. Without it, no row is marked or selected. */
  readonly gutter?: (index: number, row: Row) => RowGutter
}

/** A row on the screen. */
export interface VisibleRow {
  readonly index: number
  /** Null while the row is not loaded. */
  readonly gutter: RowGutter | null
}

/** A column on the screen, with the cells of the visible rows: null where a row is not loaded. */
export interface VisibleColumn {
  readonly place: PlacedColumn
  readonly column: GridColumn
  readonly cells: readonly (CellLook | null)[]
}

/** What a grid shows in the place it was given. */
export interface GridView {
  readonly rows: readonly VisibleRow[]
  readonly columns: readonly VisibleColumn[]
}

/** The place a search started from, to go back to it. */
interface SearchOrigin {
  readonly row: number
  readonly column: number
  readonly top: number
  readonly left: number
}

/**
 * Picks the first row to show: rows scroll as little as possible to have the cursor in view, and
 * leave no empty place at the bottom while some are hidden at the top.
 */
export function fitRows(top: number, cursor: number, count: number | null, page: number): number {
  const first = Math.max(cursor - page + 1, Math.min(top, cursor))
  return Math.max(0, count === null ? first : Math.min(first, count - page))
}

const emptyGutter: RowGutter = { mark: null, selected: false }

/** A table of rows with a cell under the cursor. `drawGrid` draws it. */
export class Grid {
  readonly columns: readonly GridColumn[]
  /** What `/` looks for in the rows in memory. The functions below change it. */
  readonly search: RowSearch
  private readonly rows: LoadedRows
  private readonly cell: CellRenderer
  private readonly gutter: ((index: number, row: Row) => RowGutter) | null
  /** The widest content seen in each column, so that columns do not shrink while scrolling. */
  private readonly widths: number[]
  /** Where the cursor was sent. It can be past the end, until the end is known. */
  private wantedRow = 0
  private wantedColumn = 0
  /** Whether the cursor goes to the last row as soon as the rows are counted. */
  private toEnd = false
  private top = 0
  private left = 0
  /** Set while the text of a search is being typed. */
  private origin: SearchOrigin | null = null
  /** Whether the cursor still has to go to the first match of what is typed. */
  private seeking = false
  /** The height of the rows when they were last drawn, for the moves by a page. */
  private page = 1

  constructor(options: GridOptions) {
    this.columns = options.columns
    const { columns, source, run, windowSize } = options
    this.rows = new LoadedRows(source, run, windowSize, () => this.search.resume())
    this.search = new RowSearch(this.rows, columns, run, () => this.seek())
    this.cell = options.cell ?? cellRenderer(defaultSettings.ui.nullText)
    this.gutter = options.gutter ?? null
    this.widths = options.columns.map((column) => Math.min(headerWidth(column), maxColumnWidth))
  }

  /** The row of the cursor, from 0. */
  get row(): number {
    const { count } = this.rows
    if (count === null) {
      return this.wantedRow
    }
    return Math.max(0, this.toEnd ? count - 1 : Math.min(this.wantedRow, count - 1))
  }

  /** The column of the cursor, from 0. */
  get column(): number {
    return this.wantedColumn
  }

  /** How many rows there are, or null until the end was reached. */
  get rowCount(): number | null {
    return this.rows.count
  }

  /** Whether the cursor waits for the rows to be counted. */
  get isCounting(): boolean {
    return this.rows.isCounting
  }

  /** The values of a row, or undefined while it is not loaded. */
  rowAt(index: number): Row | undefined {
    return this.rows.at(index)
  }

  /** The index of the first loaded row that passes a test, or null when none does. */
  findRow(matches: (row: Row) => boolean): number | null {
    return this.rows.find(matches)
  }

  /** How many rows are in memory: the search only looks in those. */
  get loadedCount(): number {
    return this.rows.loaded().reduce((sum, { rows }) => sum + rows.length, 0)
  }

  /** Whether the text of a search is being typed. */
  get isTypingSearch(): boolean {
    return this.origin !== null
  }

  /** Starts a search from the cursor: `typeSearch` gives it its text. */
  startSearch(): void {
    const { row, column, top, left } = this
    this.origin = { row, column, top, left }
    this.search.start("", { row, column })
  }

  /**
   * Changes the text of the search that has started, and goes to the first match from where it
   * started, around the end of the rows. Without a match, the cursor is where it started.
   */
  typeSearch(pattern: string): void {
    const { origin } = this
    if (origin === null) {
      return
    }
    this.goToOrigin(origin)
    this.search.start(pattern, { row: origin.row, column: origin.column })
    this.seeking = true
    this.seek()
  }

  /** Ends the typing and keeps the text, for `searchAgain`. Returns whether a cell matches. */
  acceptSearch(): boolean {
    this.search.finish()
    this.seek()
    this.seeking = false
    this.origin = null
    return this.search.pattern === "" || this.search.count > 0
  }

  /** Goes back to where the search started and forgets its text. */
  cancelSearch(): void {
    if (this.origin !== null) {
      this.goToOrigin(this.origin)
    }
    this.clearSearch()
  }

  /** Forgets the text of the search: nothing is highlighted any more. */
  clearSearch(): void {
    this.origin = null
    this.seeking = false
    this.search.start("", { row: 0, column: 0 })
  }

  /**
   * Goes that many matches forward, or back when it is negative, around the ends of the rows in
   * memory. Returns whether a cell matches.
   */
  searchAgain(count: number): boolean {
    const match = this.search.next({ row: this.row, column: this.column }, count)
    if (match === null) {
      return false
    }
    this.goToRow(match.row)
    this.goToColumn(match.column)
    return true
  }

  /** Moves the cursor to a row, or to the last one when there are fewer. */
  goToRow(index: number): void {
    this.toEnd = false
    this.wantedRow = Math.max(0, index)
    this.rows.stopCount()
    this.rows.retry()
  }

  /** Moves the cursor by a number of rows. */
  moveRows(distance: number): void {
    this.goToRow(this.row + distance)
  }

  /** Moves the cursor to the last row, which may have to be counted first. */
  goToLastRow(): void {
    this.toEnd = true
    this.rows.retry()
    this.rows.startCount()
  }

  /** Moves the cursor and the rows in view together, by a number of pages. */
  scrollPages(pages: number): void {
    const step = Math.max(1, Math.floor(this.page * Math.abs(pages)))
    const distance = pages < 0 ? -step : step
    this.moveRows(distance)
    this.top = Math.max(0, this.top + distance)
  }

  /** Moves the cursor to a column, or to the nearest one. */
  goToColumn(index: number): void {
    this.wantedColumn = Math.max(0, Math.min(index, this.columns.length - 1))
  }

  /** Moves the cursor by a number of columns. */
  moveColumns(distance: number): void {
    this.goToColumn(this.wantedColumn + distance)
  }

  /** Cancels the requests and closes the source. The rows in memory can still be drawn. */
  close(): void {
    this.rows.close()
  }

  /**
   * Fits the rows and columns in a place of that size, with the cursor in view, and requests the
   * rows that are missing. Called at each frame: a resize is only seen there.
   */
  show(theme: Theme, columns: number, rows: number): GridView {
    const count = this.rows.count
    this.wantedRow = this.row
    if (count !== null) {
      this.toEnd = false
    }
    this.page = Math.max(1, rows)
    this.top = fitRows(this.top, this.wantedRow, count, this.page)
    const end = this.top + Math.max(0, rows)
    this.rows.show(this.top, end)

    const loaded: (Row | undefined)[] = []
    const visibleRows: VisibleRow[] = []
    for (let index = this.top; index < Math.min(end, count ?? end); index++) {
      const row = this.rows.at(index)
      loaded.push(row)
      const gutter = row === undefined ? null : (this.gutter?.(index, row) ?? emptyGutter)
      visibleRows.push({ index, gutter })
    }

    const looks = new Map<number, (CellLook | null)[]>()
    const widthAt = (index: number) => {
      if (!looks.has(index)) {
        looks.set(index, this.look(theme, index, loaded))
      }
      return this.widths[index] ?? 0
    }
    const { left, wantedColumn: cursor } = this
    const fit = { left, cursor, count: this.columns.length, room: columns }
    const placed = fitColumns(fit, widthAt)
    this.left = placed[0]?.index ?? 0
    const visibleColumns: VisibleColumn[] = []
    for (const place of placed) {
      const column = this.columns[place.index]
      if (column !== undefined) {
        visibleColumns.push({ place, column, cells: looks.get(place.index) ?? [] })
      }
    }
    return { rows: visibleRows, columns: visibleColumns }
  }

  private goToOrigin({ row, column, top, left }: SearchOrigin): void {
    this.goToRow(row)
    this.goToColumn(column)
    this.top = top
    this.left = left
  }

  /** Goes to the first match of what is typed, once it is known. */
  private seek(): void {
    const match = this.seeking ? this.search.first() : null
    if (match !== null) {
      this.seeking = false
      this.goToRow(match.row)
      this.goToColumn(match.column)
    }
  }

  /** Renders the visible cells of a column, and widens it to what they need. */
  private look(
    theme: Theme,
    index: number,
    rows: readonly (Row | undefined)[],
  ): (CellLook | null)[] {
    const column = this.columns[index]
    if (column === undefined) {
      return []
    }
    let width = this.widths[index] ?? 0
    const cells: (CellLook | null)[] = []
    for (const row of rows) {
      const look = row === undefined ? null : this.cell(row[index] ?? null, column, theme)
      cells.push(look)
      if (look !== null && width < maxColumnWidth) {
        width = Math.max(width, Math.min(cellWidth(look), maxColumnWidth))
      }
    }
    this.widths[index] = width
    return cells
  }
}
