// The state of a grid: its columns, the rows in memory, the cell under the cursor, the selected
// rows, and what is in view. It knows nothing of where the rows come from, besides the
// `DataSource` it reads.
import type { Rect } from "tui"
import { type DataSource, defaultSettings, type Row } from "../../core/index.ts"
import type { ProjectedNewRow, ProjectedRow, RowMark } from "../queue/projection.ts"
import type { Theme } from "../theme.ts"
import { type CellLook, type CellRenderer, cellRenderer, cellWidth, defaultLook } from "./cells.ts"
import { ColumnChoices, columnKeys, maxChosenWidth, minChosenWidth } from "./choices.ts"
import {
  columnGap,
  fitColumns,
  type GridColumn,
  headerWidth,
  maxColumnWidth,
  type PlacedColumn,
} from "./columns.ts"
import { NewRowPlaces, type NewRowSpot, type NewRows } from "./new-rows.ts"
import { type BackgroundCount, LoadedRows, type RunEffect } from "./rows.ts"
import { RowSearch } from "./search.ts"
import { type SelectedRow, Selection } from "./selection.ts"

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
  /** Tells what the queue does to a row that was read. Without it, no row is changed. */
  readonly changes?: (row: Row) => ProjectedRow
  /** The rows of the queue to show among those that are read. Without it, there are none. */
  readonly newRows?: NewRows
  /**
   * Where every column of the primary key is in a row. Rows with the same key are one row for the
   * selection. Without it, a selected row is known by its place in the result.
   */
  readonly key?: readonly number[]
  /**
   * The widths and the hidden columns. Pass those of the previous grid of the same buffer when its
   * statement runs again. Without them, every column is shown and follows its content.
   */
  readonly choices?: ColumnChoices
  /**
   * Lets the rows be counted while nothing else is read. Without it, they are only counted to go to
   * the last one.
   */
  readonly count?: BackgroundCount
}

/** The most rows that can be selected at once, of which those not loaded have to be read. */
export const maxRange = 10_000

// Short, for the status line to show all of them on a small screen.
const rangeTooLong = "Too many rows: select at most 10,000."

const newNotSelected = "A new row cannot be selected."

const stillCounting = "Wait until the rows are counted."

/** A row on the screen. */
export interface VisibleRow {
  /** Its place in the result, or null for a new row. */
  readonly index: number | null
  /** Whether the cursor is on it. */
  readonly current: boolean
  /** Null while the row is not loaded, unless it is selected. */
  readonly gutter: RowGutter | null
}

/** A column on the screen, with the cells of the visible rows: null where a row is not loaded. */
export interface VisibleColumn {
  readonly place: PlacedColumn
  readonly column: GridColumn
  readonly cells: readonly (CellLook | null)[]
  /** For each of these cells, whether it shows a value of the queue and not the one that was read. */
  readonly changed: readonly boolean[]
}

/** Where the cell under the cursor was drawn, for what is drawn over it. */
export interface CursorPlace {
  readonly cell: Rect
  /** The header and the rows of the grid, without its gutter. */
  readonly around: Rect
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
  /** The id of the new row it was on, or null. */
  readonly newRow: string | null
}

/** Rows of a grid that something is about to be done to. */
export interface RowsAtCursor {
  /** The ids of the new ones. */
  readonly newRows: readonly string[]
  /** The places of the others in the result. */
  readonly indexes: readonly number[]
}

/**
 * Picks the first row to show: rows scroll as little as possible to have the cursor in view, and
 * leave no empty place at the bottom while some are hidden at the top.
 */
export function fitRows(top: number, cursor: number, count: number | null, page: number): number {
  const first = Math.max(cursor - page + 1, Math.min(top, cursor))
  return Math.max(0, count === null ? first : Math.min(first, count - page))
}

function inOrder(rows: Iterable<SelectedRow>): SelectedRow[] {
  return [...rows].sort((a, b) => a.index - b.index)
}

/** Consecutive rows, from `first` to before `end`. */
interface RowRange {
  readonly first: number
  readonly end: number
}

/** A table of rows with a cell under the cursor. `drawGrid` draws it. */
export class Grid {
  /** What the server says of each column, in the same order. */
  readonly fields: DataSource["fields"]
  /** What gives the rows. The grid reads and closes it: others only ask what it is. */
  readonly source: DataSource
  /** What `/` looks for in the rows in memory. The functions below change it. */
  readonly search: RowSearch
  /** What the user chose for the columns, to give to the next grid of the same buffer. */
  readonly choices: ColumnChoices
  private described: readonly GridColumn[]
  private readonly keys: readonly string[]
  /** The columns that are not hidden, by their index in `columns`. */
  private shown: readonly number[] = []
  private readonly rows: LoadedRows
  private readonly cell: CellRenderer
  private readonly changes: ((row: Row) => ProjectedRow) | null
  /** Where the new rows are among those of the result. */
  private readonly added: NewRowPlaces
  /** Read it with `selection`, which leaves out the rows that no longer exist. */
  private readonly chosen: Selection
  /** Where the range of rows being selected starts. It ends at the cursor. */
  private anchor: number | null = null
  /** Whether every loaded row was selected, and for which rows and selection. */
  private all = { rows: -1, selection: -1, selected: false }
  /** The widest content seen in each column, so that columns do not shrink while scrolling. */
  private widths: number[]
  /** Where the cursor was sent. It can be past the end, until the end is known. */
  private wantedRow = 0
  private wantedColumn = 0
  /** The id of the new row the cursor was sent to: `wantedRow` is then the row below it. */
  private wantedNew: string | null = null
  /** Whether the cursor goes to the last row as soon as the rows are counted. */
  private toEnd = false
  /** The first line on the screen, new rows included. */
  private top = 0
  private left = 0
  /** Set while the text of a search is being typed. */
  private origin: SearchOrigin | null = null
  /** Whether the cursor still has to go to the first match of what is typed. */
  private seeking = false
  /** The height of the rows when they were last drawn, for the moves by a page. */
  private page = 1
  /** The columns on the screen when they were last drawn. */
  private placed: readonly PlacedColumn[] = []
  /** The width of the columns when they were last drawn: none is wider. */
  private room = maxChosenWidth
  /** Set by `drawGrid`: null until it was drawn, or when there was no room for the cell. */
  cursorPlace: CursorPlace | null = null

  constructor(options: GridOptions) {
    this.described = options.columns
    const { columns, source, run, windowSize, count = null } = options
    this.source = source
    this.fields = source.fields
    this.chosen = new Selection(options.key ?? [])
    const receive = (offset: number, rows: readonly Row[]) => {
      this.chosen.learn(offset, rows)
      this.search.resume()
    }
    this.rows = new LoadedRows(source, run, windowSize, receive, count)
    this.search = new RowSearch(
      this.rows,
      columns,
      run,
      () => this.seek(),
      (index) => this.isHidden(index),
    )
    this.cell = options.cell ?? cellRenderer(defaultSettings.ui.nullText)
    this.changes = options.changes ?? null
    this.added = new NewRowPlaces(options.newRows ?? null)
    this.widths = this.headerWidths()
    this.choices = options.choices ?? new ColumnChoices()
    this.keys = columnKeys(columns.map((column) => column.name))
    this.listShown()
    this.goToColumn(0)
  }

  /** The columns, in the order of the values of a row. */
  get columns(): readonly GridColumn[] {
    return this.described
  }

  /** The row of the cursor in the result, from 0. On a new row, it is the nearest one: see `newRow`. */
  get row(): number {
    const { count } = this.rows
    if (count === null) {
      return this.wantedRow
    }
    return Math.max(0, this.toEnd ? count - 1 : Math.min(this.wantedRow, count - 1))
  }

  /** The new row under the cursor, or null when the cursor is on a row of the result. */
  get newRow(): ProjectedNewRow | null {
    return this.added.at(this.newPosition())
  }

  /** How many new rows are shown. */
  get newCount(): number {
    return this.added.count
  }

  /** The column of the cursor, from 0. */
  get column(): number {
    return this.wantedColumn
  }

  /** How many columns are hidden. */
  get hiddenCount(): number {
    return this.columns.length - this.shown.length
  }

  /** The columns that are not hidden, by their index in `columns`. */
  get shownColumns(): readonly number[] {
    return this.shown
  }

  /** How many rows there are, or null until the end was reached. */
  get rowCount(): number | null {
    return this.rows.count
  }

  /** About how many rows there are, or null when the count is known or nothing tells. */
  get estimate(): number | null {
    return this.rows.estimate
  }

  /** How long the server took to give the last rows that were read, in milliseconds. */
  get durationMs(): number {
    return this.source.lastDurationMs
  }

  /** The command tag of a statement that ran once, such as `UPDATE 3`, or null for a query. */
  get command(): string | null {
    return this.source.command
  }

  /** Whether there were more rows than those that can be shown. */
  get isTruncated(): boolean {
    return this.source.truncated
  }

  /** Whether `close` was called. */
  get isClosed(): boolean {
    return this.rows.isClosed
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
    const newRow = this.newRow?.row.id ?? null
    this.origin = { row, column, top, left, newRow }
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
    const below = this.newRow === null ? null : this.rowBelowCursor()
    // From a new row, the matches are those of the rows below it, then those above.
    const from =
      below === null
        ? { row: this.row, column: this.column }
        : { row: below, column: count > 0 ? -1 : 0 }
    const match = this.search.next(from, count)
    if (match === null) {
      return false
    }
    this.goToRow(match.row)
    this.goToColumn(match.column)
    return true
  }

  /** Moves the cursor to a row of the result, or to the last one when there are fewer. */
  goToRow(index: number): void {
    this.wantedNew = null
    this.sendTo(index)
  }

  /** Moves the cursor to a new row. Returns false when it is not shown. */
  goToNewRow(id: string): boolean {
    const position = this.added.positionOf(id)
    if (position < 0) {
      return false
    }
    this.wantedNew = id
    this.sendTo(this.added.rowBelow(position, this.rows.count))
    return true
  }

  /** Moves the cursor to the first line, be it a new row. */
  goToFirstRow(): void {
    this.goToLine(0)
  }

  /** The place above or below the cursor, for `placeNewRows`. */
  spot(side: NewRowSpot["side"]): NewRowSpot {
    const { newRow } = this
    const row = newRow === null ? this.row : this.rowBelowCursor()
    // Below the cursor of a result without rows, there is nothing to be below of.
    return this.rows.count === 0 && newRow === null
      ? { side: "above", row: 0, beside: null }
      : { side, row, beside: newRow?.row.id ?? null }
  }

  /** Shows new rows at a place, in that order, and moves the cursor to the first one. */
  placeNewRows(ids: readonly string[], spot: NewRowSpot): void {
    this.added.put(ids, spot)
    this.goToNewRow(ids[0] ?? "")
  }

  /** The row of the cursor and those on the lines below it, `count` at most. */
  linesFromCursor(count: number): RowsAtCursor {
    const { rows, added } = this
    const newRows: string[] = []
    const indexes: number[] = []
    const first = this.cursorLine
    const end = Math.min(first + count, this.lineCount ?? first + count)
    for (let line = first; line < end; line++) {
      const { kind, index } = added.onLine(line, rows.count)
      const id = kind === "new" ? added.at(index)?.row.id : undefined
      if (id !== undefined) {
        newRows.push(id)
      } else {
        indexes.push(index)
      }
    }
    return { newRows, indexes }
  }

  private sendTo(index: number): void {
    this.toEnd = false
    this.wantedRow = Math.max(0, index)
    this.rows.stopCount()
    this.rows.retry()
  }

  /** Moves the cursor by a number of lines, new rows included. */
  moveRows(distance: number): void {
    this.goToLine(this.cursorLine + distance)
  }

  /** Moves the cursor to the last line, be it a new row. The rows may have to be counted first. */
  goToLastRow(): void {
    this.wantedNew = null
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

  /**
   * Moves the lines in view by a number of lines, down or up, and not past the ends. The cursor only
   * moves to stay in view.
   */
  scrollRows(distance: number): void {
    const { lineCount } = this
    const lowest =
      lineCount === null ? Number.POSITIVE_INFINITY : Math.max(0, lineCount - this.page)
    const top = Math.max(0, Math.min(this.top + distance, lowest))
    this.goToLine(Math.max(top, Math.min(this.cursorLine, top + this.page - 1)))
    this.top = top
  }

  /**
   * The line, new rows included, that was last drawn at a place below the header, counted from 0.
   * Null when nothing is drawn there.
   */
  lineAt(place: number): number | null {
    const line = this.top + place
    const { lineCount } = this
    const isDrawn = place >= 0 && place < this.page && (lineCount === null || line < lineCount)
    return isDrawn ? line : null
  }

  /**
   * The column that was last drawn at a place, counted from the left of the columns, or null. The
   * space after a column belongs to it.
   */
  columnAt(x: number): number | null {
    const place = this.placed.find((one) => x >= one.x && x < one.x + one.width + columnGap)
    return place?.index ?? null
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

  /** Whether a range of rows is being selected: it follows the cursor. */
  get isSelectingRange(): boolean {
    return this.anchor !== null
  }

  /** How many rows are selected, those of the range included. */
  get selectedCount(): number {
    const range = this.range()
    const { selection } = this
    return range === null
      ? selection.size
      : selection.size + range.end - range.first - selection.countIn(range.first, range.end)
  }

  /** Whether every loaded row is selected. */
  get isAllSelected(): boolean {
    const { rows, selection } = this
    if (this.all.rows !== rows.version || this.all.selection !== selection.version) {
      const windows = rows.loaded()
      const selected =
        selection.size > 0 &&
        windows.length > 0 &&
        windows.every((window) =>
          window.rows.every((row, position) => selection.has(window.offset + position, row)),
        )
      this.all = { rows: rows.version, selection: selection.version, selected }
    }
    return this.all.selected
  }

  /** Whether a row is selected, be it by the range. */
  isSelected(index: number): boolean {
    const range = this.range()
    const inRange = range !== null && index >= range.first && index < range.end
    return inRange || this.selection.has(index, this.rows.at(index))
  }

  /**
   * Selects the row of the cursor, or takes it out of the selection, and moves down. With a count,
   * does it that many times. While a range is being selected, ends it instead: its rows are
   * selected, or taken out of the selection when they all were in it.
   *
   * @returns why nothing was done, as a sentence for the user, or null.
   */
  toggleSelected(count = 1): string | null {
    const { rows, selection } = this
    const range = this.range()
    if (range === null && this.newRow !== null) {
      return newNotSelected
    }
    const { first, end } = range ?? this.within(this.row, this.row + count)
    const refusal = this.refusal(end - first)
    if (refusal !== null) {
      return refusal
    }
    const indexes = Array.from({ length: end - first }, (_, position) => first + position)
    const selected = indexes.map((index) => selection.has(index, rows.at(index)))
    const complete = !selected.includes(false)
    for (const [position, index] of indexes.entries()) {
      if (range === null ? selected[position] === true : complete) {
        selection.remove(index, rows.at(index))
      } else {
        selection.add(index, rows.at(index))
      }
    }
    if (range === null) {
      // Past the new rows, which cannot be selected.
      this.goToRow(this.row + count)
    }
    this.anchor = null
    return null
  }

  /**
   * Moves the cursor to a line, then does what `toggleSelected` does there: a range that is being
   * selected ends on that line. The cursor stays on it.
   *
   * @returns why nothing was done, as a sentence for the user, or null.
   */
  toggleLine(line: number): string | null {
    this.goToLine(line)
    const refusal = this.toggleSelected()
    this.goToLine(line)
    return refusal
  }

  /**
   * Starts to select the rows from the one of the cursor to where it goes.
   *
   * @returns why nothing was done, as a sentence for the user, or null.
   */
  startRange(): string | null {
    const refusal = this.newRow === null ? this.refusal(1) : newNotSelected
    if (refusal === null) {
      this.anchor = this.row
    }
    return refusal
  }

  /** Forgets the range. The rows selected before stay selected. */
  leaveRange(): void {
    this.anchor = null
  }

  /** Selects every loaded row, or nothing when they all are selected. */
  toggleAll(): void {
    const { rows, selection } = this
    this.anchor = null
    if (this.isAllSelected) {
      selection.clear()
      return
    }
    for (const window of rows.loaded()) {
      for (const [position, row] of window.rows.entries()) {
        selection.add(window.offset + position, row)
      }
    }
  }

  /** Selects nothing, and forgets the range. Call it once the selected rows were used. */
  clearSelection(): void {
    this.anchor = null
    this.selection.clear()
  }

  /**
   * The selected rows, those of the range included, in the order of the result. The ones that
   * were never loaded are read first, without those that turn out to be past the end. Rejects with a
   * sentence for the user when the range is too long, and when the rows cannot be read.
   */
  async selectedRows(signal?: AbortSignal): Promise<readonly SelectedRow[]> {
    const { found, unread } = this.gatherSelected()
    for (const [index, row] of await this.rows.read(unread, signal)) {
      found.set(this.selection.nameOf(index, row), { index, row })
    }
    return inOrder(found.values())
  }

  /**
   * The same rows without waiting, or null when some have to be read first. Throws as `selectedRows`
   * rejects.
   */
  selectedInMemory(): readonly SelectedRow[] | null {
    const { found, unread } = this.gatherSelected()
    return unread.length === 0 ? inOrder(found.values()) : null
  }

  private gatherSelected(): { found: Map<string, SelectedRow>; unread: number[] } {
    const { rows, selection } = this
    const range = this.range()
    if (range !== null) {
      const refusal = this.refusal(range.end - range.first)
      if (refusal !== null) {
        throw new Error(refusal)
      }
    }
    const found = new Map<string, SelectedRow>()
    const unread: number[] = []
    const take = (index: number, row: Row | null) => {
      if (row === null) {
        unread.push(index)
      } else {
        found.set(selection.nameOf(index, row), { index, row })
      }
    }
    for (const { index, row } of selection.places()) {
      take(index, row)
    }
    for (let index = range?.first ?? 0; index < (range?.end ?? 0); index++) {
      const row = rows.at(index)
      if (!selection.has(index, row)) {
        take(index, row ?? null)
      }
    }
    return { found, unread }
  }

  /**
   * The row of the cursor and those after it, `count` at most: fewer when the result ends before.
   * The ones that are not loaded are read first. Rejects as `selectedRows` does.
   */
  async rowsFromCursor(count: number, signal?: AbortSignal): Promise<readonly SelectedRow[]> {
    const { first, end } = this.within(this.row, this.row + count)
    const refusal = this.refusal(end - first)
    if (refusal !== null) {
      throw new Error(refusal)
    }
    return this.readRows(
      Array.from({ length: end - first }, (_, position) => first + position),
      signal,
    )
  }

  /** Rows of the result by their place, read first when they are not loaded. */
  async readRows(
    indexes: readonly number[],
    signal?: AbortSignal,
  ): Promise<readonly SelectedRow[]> {
    const found = await this.rows.read(indexes, signal)
    return [...found].map(([index, row]): SelectedRow => ({ index, row }))
  }

  /**
   * Gives every row of the result to `take`, hidden columns included, as `DataSource.readAll` does.
   * The rows in memory stay as they are.
   */
  async readAll(take: (rows: readonly Row[]) => Promise<void>, signal: AbortSignal): Promise<void> {
    this.stopCounting()
    await this.source.readAll(take, { signal })
  }

  /**
   * Replaces what is known of the columns, such as their keys, which can be read after the rows.
   * They must be the same ones, with values of the same kinds. `key` is as in the options: the rows
   * that are selected stay selected.
   */
  describe(columns: readonly GridColumn[], key: readonly number[] = []): void {
    this.described = columns
    this.chosen.useKey(key)
    for (const [index, width] of this.headerWidths().entries()) {
      this.widths[index] = Math.max(this.widths[index] ?? 0, width)
    }
  }

  /** Puts the cursor and the view where they are in another grid, whose statement ran again. */
  takePlaceOf(other: Grid): void {
    this.added.takePlacesOf(other.added)
    const newRow = other.newRow?.row.id ?? null
    this.goToRow(other.row)
    // It is only shown once the tables of the rows are known.
    this.wantedNew = newRow
    this.goToColumn(other.column)
    this.top = other.top
    this.left = other.left
  }

  /**
   * Puts the cursor on the column where it is in another grid, whose rows were filtered or sorted.
   * It starts from the first row: the others are not in the same place any more.
   */
  takeColumnOf(other: Grid): void {
    this.goToColumn(other.column)
    this.left = other.left
  }

  /** Stops counting the rows, to leave the connection to something else. */
  stopCounting(): void {
    this.toEnd = false
    this.rows.stopCounting()
  }

  /**
   * Reads the rows again after some were written, and selects nothing. The cursor, the columns and the
   * search stay. `update` is the one of `DataSource.refresh`.
   */
  refresh(update: (row: Row) => Row | null): void {
    this.clearSelection()
    this.rows.refresh(update)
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
    // Before `toEnd` is forgotten: the last line can be a new row.
    this.wantedNew = this.newRow?.row.id ?? this.wantedNew
    this.wantedRow = this.newRow === null ? this.row : this.rowBelowCursor()
    if (count !== null) {
      this.toEnd = false
    }
    this.page = Math.max(1, rows)
    const { lineCount, cursorLine } = this
    this.top = fitRows(this.top, cursorLine, lineCount, this.page)
    const end = this.top + Math.max(0, rows)
    const first = this.rowFromLine(this.top)
    // One at least, even when new rows fill the screen: the end of the rows is only known by reading.
    this.rows.show(first, Math.max(first + 1, this.rowFromLine(end)))

    const loaded: (Row | undefined)[] = []
    const projected: (ProjectedRow | null)[] = []
    const visibleRows: VisibleRow[] = []
    for (let line = this.top; line < Math.min(end, lineCount ?? end); line++) {
      const current = line === cursorLine
      const { kind, index } = this.added.onLine(line, count)
      const newRow = kind === "new" ? this.added.at(index) : null
      if (newRow !== null) {
        const { mark, overlay } = newRow
        loaded.push(undefined)
        projected.push({ mark, overlay })
        visibleRows.push({ index: null, current, gutter: { mark, selected: false } })
        continue
      }
      const row = this.rows.at(index)
      loaded.push(row)
      const selected = this.isSelected(index)
      const change = row === undefined ? null : (this.changes?.(row) ?? null)
      projected.push(change)
      const mark: RowMark | null = change?.mark ?? null
      visibleRows.push({
        index,
        current,
        gutter: row === undefined && !selected ? null : { mark, selected },
      })
    }

    const looks = new Map<number, (CellLook | null)[]>()
    const widthAt = (position: number) => {
      const index = this.shown[position] ?? 0
      if (!looks.has(index)) {
        looks.set(index, this.look(theme, index, loaded, projected))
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
        const cells = looks.get(index) ?? []
        const changed = projected.map((change) => change?.overlay.has(index) === true)
        visibleColumns.push({ place, column, cells, changed })
      }
    }
    this.placed = visibleColumns.map(({ place }) => place)
    this.left = visibleColumns[0]?.place.index ?? 0
    return { rows: visibleRows, columns: visibleColumns }
  }

  /** How many lines there are, or null while the rows are not counted. */
  private get lineCount(): number | null {
    const { count } = this.rows
    return count === null ? null : count + this.added.count
  }

  /** The line of the cursor. */
  private get cursorLine(): number {
    const { count } = this.rows
    const position = this.newPosition()
    return position < 0 ? this.added.lineOfRow(this.row, count) : this.added.lineOf(position, count)
  }

  /** The position of the cursor among the new rows, or -1 when it is not on one. */
  private newPosition(): number {
    const { added } = this
    const { count } = this.rows
    if (this.toEnd) {
      const last = added.count - 1
      return count !== null && last >= 0 && added.rowBelow(last, count) === count ? last : -1
    }
    const position = this.wantedNew === null ? -1 : added.positionOf(this.wantedNew)
    // Without rows in the result, there is nowhere else to be.
    return position < 0 && count === 0 && added.count > 0 ? 0 : position
  }

  /** The row of the result below the new row of the cursor. It is past the end after the last one. */
  private rowBelowCursor(): number {
    return this.added.rowBelow(this.newPosition(), this.rows.count)
  }

  /** The first row of the result from a line on. */
  private rowFromLine(line: number): number {
    const { count } = this.rows
    const { kind, index } = this.added.onLine(line, count)
    return kind === "new" ? this.added.rowBelow(index, count) : index
  }

  /** Moves the cursor to a line, new rows included, or to the last one when there are fewer. */
  goToLine(line: number): void {
    const { lineCount } = this
    const last = lineCount === null ? line : Math.min(line, lineCount - 1)
    const { kind, index } = this.added.onLine(Math.max(0, last), this.rows.count)
    const id = kind === "new" ? this.added.at(index)?.row.id : undefined
    if (id === undefined) {
      this.goToRow(index)
    } else {
      this.goToNewRow(id)
    }
  }

  private goToOrigin({ row, column, top, left, newRow }: SearchOrigin): void {
    this.goToRow(row)
    this.wantedNew = newRow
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

  private get selection(): Selection {
    this.chosen.trim(this.rows.count)
    return this.chosen
  }

  /** Leaves out the rows that do not exist, as far as it is known. */
  private within(first: number, end: number): RowRange {
    const count = this.rows.count ?? end
    return { first: Math.min(first, count), end: Math.min(end, count) }
  }

  /** The rows from where the range started to the cursor, or null when there is no range. */
  private range(): RowRange | null {
    const { anchor, row } = this
    if (anchor === null) {
      return null
    }
    // Rows may have been removed since the range was started.
    const last = (this.rows.count ?? anchor + 1) - 1
    const start = Math.max(0, Math.min(anchor, last))
    if (this.newRow !== null) {
      // The new row itself is not selected, nor the row on its other side.
      const below = this.rowBelowCursor()
      return start < below ? this.within(start, below) : this.within(below, start + 1)
    }
    return this.within(Math.min(start, row), Math.max(start, row) + 1)
  }

  /** Says why that many rows cannot be selected now, or returns null when they can. */
  private refusal(rows: number): string | null {
    // The cursor is on its way to the last row: it is not yet on the row the user means.
    return this.rows.isCounting ? stillCounting : rows > maxRange ? rangeTooLong : null
  }

  /**
   * Renders the visible cells of a column, as they will be once the queue is applied, and widens it
   * to what they need.
   */
  private look(
    theme: Theme,
    index: number,
    rows: readonly (Row | undefined)[],
    projected: readonly (ProjectedRow | null)[],
  ): (CellLook | null)[] {
    const column = this.columns[index]
    if (column === undefined) {
      return []
    }
    let width = this.widths[index] ?? 0
    const cells: (CellLook | null)[] = []
    for (const [position, row] of rows.entries()) {
      const change = projected[position] ?? null
      const queued = change?.overlay.get(index)
      const look =
        queued?.kind === "default"
          ? defaultLook(theme)
          : queued !== undefined
            ? this.cell(queued.value, column, theme)
            : row !== undefined
              ? this.cell(row[index] ?? null, column, theme)
              : // Nothing is known of what the query computes from a new row.
                change?.mark === "new"
                ? { text: "", tail: "", color: theme.muted, italic: false }
                : null
      cells.push(look)
      if (look !== null && width < maxColumnWidth) {
        width = Math.max(width, Math.min(cellWidth(look), maxColumnWidth))
      }
    }
    this.widths[index] = width
    return cells
  }
}
