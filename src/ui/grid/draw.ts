// Draws a grid: a header that stays in place, a gutter, and the visible cells.
import { type Color, drawMatches, findMatch, paint, type StyleInput, truncate, widthOf } from "tui"
import { drawSearchLine } from "../components/search-line.ts"
import { type Area, put, styleOn } from "../draw.ts"
import { writeDuration } from "../duration.ts"
import type { RowMark } from "../queue/projection.ts"
import type { Theme } from "../theme.ts"
import { type CellLook, fitCell } from "./cells.ts"
import { type GridColumn, keyMarker, type PlacedColumn, sortMarker } from "./columns.ts"
import type { Grid, RowGutter } from "./grid.ts"

/** The columns on the left of the cells: a mark, a space, a box, a space. */
export const gutterColumns = 4

/** The place of the box in the gutter. */
export const boxColumn = 2

/** Stands for a value that is not loaded yet. */
function placeholder(theme: Theme): CellLook {
  return { text: "…", tail: "", color: theme.faint, italic: false }
}

/** Marks differ by their sign too, never by their colour alone. */
function markOf(mark: RowMark, theme: Theme): { sign: string; color: Color } {
  return mark === "new"
    ? { sign: "+", color: theme.added }
    : mark === "deleted"
      ? { sign: "-", color: theme.removed }
      : { sign: "~", color: theme.changed }
}

function boxOf(selected: boolean): string {
  return selected ? "◼" : "◻"
}

function drawHeader(area: Area, column: GridColumn, place: PlacedColumn, active: boolean): void {
  const { theme } = area
  const { width } = place
  const x = gutterColumns + place.x
  const color = active ? theme.focus : theme.text
  const key = keyMarker(column)
  const sort = sortMarker(column)
  const room = width - widthOf(key + sort)
  if (room < 1) {
    put(area, x, 0, truncate(column.name, width), { fg: color, bold: true })
    return
  }
  const name = truncate(column.name, room)
  const start = column.align === "right" ? x + room - widthOf(name) : x
  const afterName = put(area, start, 0, name, { fg: color, bold: true })
  const afterKey = put(area, afterName, 0, key, { fg: theme.muted })
  put(area, afterKey, 0, sort, { fg: theme.focus, bold: true })
}

function drawGutter(area: Area, line: number, gutter: RowGutter, bg: Color): void {
  const { theme } = area
  if (gutter.mark !== null) {
    const { sign, color } = markOf(gutter.mark, theme)
    put(area, 0, line, sign, { fg: color, bg, bold: true })
  }
  // A new row cannot be selected.
  if (gutter.mark !== "new") {
    put(area, boxColumn, line, boxOf(gutter.selected), {
      fg: gutter.selected ? theme.focus : theme.faint,
      bg,
    })
  }
}

/** Writes a text with what the search matches highlighted. Returns the column after it. */
function putMatches(
  area: Area,
  column: number,
  line: number,
  text: string,
  pattern: string,
  style: StyleInput,
  match: StyleInput,
): number {
  const { frame, theme, rect } = area
  const whole = styleOn(theme, style)
  const [x, y] = [rect.x + column, rect.y + line]
  return drawMatches(frame, x, y, text, pattern, whole, rect, match) - rect.x
}

/**
 * Draws the grid in the whole area, with the text of the search below it while it is typed. The
 * cursor is only bright with the focus. Drawing requests the rows that are missing: they appear
 * once the source answers.
 */
export function drawGrid(area: Area, grid: Grid, focused: boolean): void {
  const { frame, theme, rect } = area
  const { search, isTypingSearch } = grid
  const { pattern } = search
  const rows = rect.rows - 1 - (isTypingSearch ? 1 : 0)
  const view = grid.show(theme, rect.columns - gutterColumns, rows)
  grid.cursorPlace = null

  const all = grid.isAllSelected
  put(area, boxColumn, 0, boxOf(all), { fg: all ? theme.focus : theme.muted })
  for (const { place, column } of view.columns) {
    drawHeader(area, column, place, focused && place.index === grid.column)
  }

  for (const [position, { index, current, gutter }] of view.rows.entries()) {
    const line = position + 1
    const mark = gutter?.mark ?? null
    const rowColor = mark === "new" ? theme.added : theme.changed
    const isDeleted = mark === "deleted"
    const bg =
      gutter?.selected === true ? theme.selection : current ? theme.currentRow : theme.background
    if (bg !== theme.background) {
      paint(frame, { x: rect.x, y: rect.y + line, columns: rect.columns, rows: 1 }, { bg })
    }
    if (gutter !== null) {
      drawGutter(area, line, gutter, bg)
    }
    for (const { place, column, cells, changed } of view.columns) {
      const x = gutterColumns + place.x
      const { width } = place
      const { color, italic, text, tail } = fitCell(cells[position] ?? placeholder(theme), width)
      const start = column.align === "right" ? x + width - widthOf(text + tail) : x
      const onCell = current && place.index === grid.column
      const under = !onCell ? bg : focused ? theme.cursor : theme.selection
      if (onCell) {
        const cell = { x: rect.x + x, y: rect.y + line, columns: width, rows: 1 }
        paint(frame, cell, { bg: under })
        grid.cursorPlace = {
          cell,
          around: {
            x: rect.x + gutterColumns,
            y: rect.y,
            columns: rect.columns - gutterColumns,
            rows: rows + 1,
          },
        }
      }
      const bright = onCell && focused
      const isChanged = changed[position] === true
      const fg = bright
        ? theme.onCursor
        : isDeleted
          ? theme.removed
          : isChanged && !(mark === "new" && italic)
            ? rowColor
            : color
      // Bold too: the colour of the cursor hides that of the value.
      const style = { fg, bg: under, italic, bold: isChanged, strikethrough: isDeleted }
      const tailStyle = { fg: bright ? theme.onCursor : theme.muted, bg: under }
      if (pattern === "" || index === null || !search.includes(index, place.index)) {
        const end = put(area, start, line, text, style)
        put(area, end, line, tail, tailStyle)
        continue
      }
      // Underlined on the colour of the cursor, which could not be seen under another one.
      const match = onCell
        ? styleOn(theme, { fg, bg: under, italic, bold: true, underline: true })
        : { fg: theme.onAccent, bg: theme.match }
      const inTail = findMatch(tail, pattern) >= 0
      const end =
        inTail || findMatch(text, pattern) >= 0
          ? putMatches(area, start, line, text, pattern, style, match)
          : // The match is not in what the cell shows, such as the end of a long value.
            put(area, start, line, text, match)
      putMatches(area, end, line, tail, pattern, tailStyle, match)
    }
  }
  if (grid.rowCount === 0 && grid.newCount === 0) {
    put(area, gutterColumns, 1, truncate("No rows", rect.columns - gutterColumns), {
      fg: theme.muted,
    })
  }
  if (isTypingSearch) {
    const { x, y, columns } = rect
    const last = { x, y: y + rect.rows - 1, columns, rows: 1 }
    const missed = search.isDone && pattern !== "" && search.count === 0
    drawSearchLine({ frame, theme, rect: last }, pattern, missed)
  }
}

/** What the search found, and in how many rows when some are not in memory. */
function searchPosition(grid: Grid): string {
  const { search, row, column, rowCount, loadedCount } = grid
  if (search.pattern === "") {
    return ""
  }
  const { count } = search
  const position = grid.newRow === null ? search.positionOf({ row, column }) : null
  const found = !search.isDone
    ? "searching…"
    : count === 0
      ? "no match"
      : position !== null
        ? `match ${position} of ${count}`
        : count === 1
          ? "1 match"
          : `${count} matches`
  return loadedCount === rowCount ? found : `${found} in ${loadedCount} loaded rows`
}

/**
 * Where the cursor is, for the border of the panel, with how many rows are selected and columns
 * hidden, the type of its column and the time the last rows took:
 * `row 12 of 340 · 3 selected · 2 hidden columns · status text · 12 ms`. `~340` is an estimate. The
 * end is cut when there is no room, and a search comes first:
 * `match 3 of 17 in 400 loaded rows · row 12 · status text · 12 ms`. A row that only exists in the
 * queue has no number: `new row · status text · 12 ms`.
 */
export function gridPosition(grid: Grid): string {
  const { rowCount, estimate, command, isTruncated, selectedCount } = grid
  const row = rowCount === 0 ? 0 : grid.row + 1
  const count =
    rowCount !== null
      ? ` of ${isTruncated ? "the first " : ""}${rowCount}`
      : estimate !== null
        ? ` of ~${estimate}`
        : ""
  const position = grid.newRow === null ? `row ${row}${count}` : "new row"
  const counting = grid.isCounting ? ["counting the rows…"] : []
  const selected = selectedCount === 0 ? [] : [`${selectedCount} selected`]
  const { hiddenCount } = grid
  const columns = hiddenCount === 1 ? "column" : "columns"
  const hidden = hiddenCount === 0 ? [] : [`${hiddenCount} hidden ${columns}`]
  const column = grid.columns[grid.column]
  const described = column === undefined ? "" : `${column.name} ${column.typeName}`
  const time = writeDuration(grid.durationMs)
  return [
    searchPosition(grid),
    position,
    ...counting,
    ...selected,
    ...hidden,
    described,
    command ?? "",
    time,
  ]
    .filter((part) => part !== "")
    .join(" · ")
}
