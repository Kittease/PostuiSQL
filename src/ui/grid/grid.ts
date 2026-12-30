// The state of a grid: its columns, the rows in memory, the cell under the cursor, and what is in
// view. It knows nothing of where the rows come from, besides the `DataSource` it reads.
import { type DataSource, defaultSettings, type Row } from "../../core/index.ts"
import type { RowMark } from "../queue/projection.ts"
import type { Theme } from "../theme.ts"
import { type CellLook, type CellRenderer, cellRenderer, cellWidth } from "./cells.ts"
import { ColumnChoices, columnKeys, maxChosenWidth, minChosenWidth } from "./choices.ts"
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
  /**
   * The widths and the hidden columns. Pass those of the previous grid of the same buffer when its
   * statement runs again. Without them, every column is shown and follows its content.
   */
  readonly choices?: ColumnChoices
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
  /** What the user chose for the columns, to give to the next grid of the same buffer. */
  readonly choices: ColumnChoices
  private readonly keys: readonly string[]
  /** The columns that are not hidden, by their index in `columns`. */
  private shown: readonly number[] = []
  private readonly rows: LoadedRows
  private readonly cell: CellRenderer
  private readonly gutter: ((index: number, row: Row) => RowGutter) | null
  /** The widest content seen in each column, so that columns do not shrink while scrolling. */
  private widths: number[]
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
  /** The width of the columns when they were last drawn: none is wider. */
  private room = maxChosenWidth

  constructor(options: GridOptions) {
    this.columns = options.columns
    const { columns, source, run, windowSize } = options
    this.rows = new LoadedRows(source, run, windowSize, () => this.search.resume())
    this.search = new RowSearch(
      this.rows,
      columns,
      run,
      () => this.seek(),
      (index) => this.isHidden(index),
    )
    this.cell = options.cell ?? cellRenderer(defaultSettings.ui.nullText)
    this.gutter = options.gutter ?? null
    this.widths = this.headerWidths()
    this.choices = options.choices ?? new ColumnChoices()
    this.keys = columnKeys(columns.map((column) => column.name))
    this.listShown()
    this.goToColumn(0)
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

  /** How many columns are hidden. */
  get hiddenCount(): number {
    return this.columns.length - this.shown.length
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

  /** Moves the cursor to a column, or to the nearest one that is not hidden. */
  goToColumn(index: number): void {
    const after = this.shown.find((one) => one >= index)
    const before = this.shown.findLast((one) => one <= index)
    this.wantedColumn =
      after === undefined || (before !== undefined && index - before < after - index)
        ? (before ?? 0)
        : after
  }

  /** Moves the cursor by a number of columns, without counting those that are hidden. */
  moveColumns(distance: number): void {
    const position = this.shown.indexOf(this.wantedColumn) + distance
    this.wantedColumn = this.shownAt(position)
  }

  /** Whether a column is hidden. */
  isHidden(index: number): boolean {
    return !this.shown.includes(index)
  }

  /** Makes the column of the cursor wider, or narrower when `change` is negative. */
  resizeColumn(change: number): void {
    const key = this.keys[this.wantedColumn]
    if (key === undefined) {
      return
    }
    // From what is on the screen: a column wider than the panel narrows at the first key.
    const width = Math.min(this.widthAt(this.wantedColumn), this.room)
    const widest = Math.max(minChosenWidth, Math.min(this.room, maxChosenWidth))
    this.choices.setWidth(key, Math.max(minChosenWidth, Math.min(width + change, widest)))
  }

  /** Makes every column as wide as what is in view needs, as if nothing was seen before. */
  resetWidths(): void {
    this.choices.resetWidths()
    this.widths = this.headerWidths()
  }

  /**
   * Hides the column of the cursor, and those after it up to that count. The cursor goes to the
   * next one. One column is always shown: returns false when there is no other.
   */
  hideColumns(count: number): boolean {
    const position = this.shown.indexOf(this.wantedColumn)
    const hiding = this.shown.slice(position, position + count)
    if (hiding.length === this.shown.length) {
      hiding.pop()
    }
    if (hiding.length === 0) {
      return false
    }
    for (const index of hiding) {
      this.choices.hide(this.keys[index] ?? "")
    }
    this.listShown()
    this.wantedColumn = this.shownAt(position)
    this.searchShown()
    return true
  }

  /** Shows a column if it is hidden, and moves the cursor to it. */
  showColumn(index: number): void {
    const wasHidden = this.isHidden(index)
    this.choices.show(this.keys[index] ?? "")
    this.listShown()
    this.goToColumn(index)
    if (wasHidden) {
      this.searchShown()
    }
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
    const widthAt = (position: number) => {
      const index = this.shown[position] ?? 0
      if (!looks.has(index)) {
        looks.set(index, this.look(theme, index, loaded))
      }
      return this.widthAt(index)
    }
    this.room = Math.max(1, columns)
    // `fitColumns` counts the columns shown: a position there is not an index in `columns`.
    const cursor = this.shown.indexOf(this.wantedColumn)
    const from = this.shown.findIndex((index) => index >= this.left)
    const left = from < 0 ? cursor : from
    const placed = fitColumns({ left, cursor, count: this.shown.length, room: columns }, widthAt)
    const visibleColumns: VisibleColumn[] = []
    for (const { index: position, x, width } of placed) {
      const index = this.shown[position] ?? 0
      const column = this.columns[index]
      if (column !== undefined) {
        const place: PlacedColumn = { index, x, width }
        visibleColumns.push({ place, column, cells: looks.get(index) ?? [] })
      }
    }
    this.left = visibleColumns[0]?.place.index ?? 0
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

  /** Searches again, once other columns are shown. The cursor stays where it is. */
  private searchShown(): void {
    if (this.search.pattern !== "") {
      this.search.start(this.search.pattern, { row: this.row, column: this.column })
    }
  }

  /** The widths that show the headers, before any value was seen. */
  private headerWidths(): number[] {
    return this.columns.map((column) => Math.min(headerWidth(column), maxColumnWidth))
  }

  /** The width of a column: the one chosen, or the widest content seen. */
  private widthAt(index: number): number {
    return this.choices.widthOf(this.keys[index] ?? "") ?? this.widths[index] ?? 0
  }

  /** The column at a position among those shown, or the nearest one. */
  private shownAt(position: number): number {
    const nearest = Math.max(0, Math.min(position, this.shown.length - 1))
    return this.shown.length === 0 ? 0 : (this.shown[nearest] ?? 0)
  }

  /**
   * Lists the columns that are not hidden. The choices can come from another statement, which had
   * other columns: when they would hide everything, those columns are shown again.
   */
  private listShown(): void {
    const shown: number[] = []
    for (const [index, key] of this.keys.entries()) {
      if (!this.choices.isHidden(key)) {
        shown.push(index)
      }
    }
    if (shown.length === 0) {
      for (const [index, key] of this.keys.entries()) {
        this.choices.show(key)
        shown.push(index)
      }
    }
    this.shown = shown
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
