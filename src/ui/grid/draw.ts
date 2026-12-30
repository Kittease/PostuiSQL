// Draws a grid: a header that stays in place, a gutter, and the visible cells.
import { type Color, paint, truncate, widthOf } from "tui"
import { type Area, put } from "../draw.ts"
import type { RowMark } from "../queue/projection.ts"
import type { Theme } from "../theme.ts"
import { type CellLook, fitCell } from "./cells.ts"
import { type GridColumn, keyMarker, type PlacedColumn, sortMarker } from "./columns.ts"
import type { Grid, RowGutter } from "./grid.ts"

/** The columns on the left of the cells: a mark, a space, a box, a space. */
const gutterColumns = 4

/** The place of the box in the gutter. */
const boxColumn = 2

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
  const box = gutter.selected ? "◼" : "◻"
  put(area, boxColumn, line, box, { fg: gutter.selected ? theme.focus : theme.faint, bg })
}

/**
 * Draws the grid in the whole area. The cursor is only bright with the focus. Drawing requests
 * the rows that are missing: they appear once the source answers.
 */
export function drawGrid(area: Area, grid: Grid, focused: boolean): void {
  const { frame, theme, rect } = area
  const view = grid.show(theme, rect.columns - gutterColumns, rect.rows - 1)

  put(area, boxColumn, 0, "◻", { fg: theme.muted })
  for (const { place, column } of view.columns) {
    drawHeader(area, column, place, focused && place.index === grid.column)
  }

  for (const [position, { index, gutter }] of view.rows.entries()) {
    const line = position + 1
    const current = index === grid.row
    const bg =
      gutter?.selected === true ? theme.selection : current ? theme.currentRow : theme.background
    if (bg !== theme.background) {
      paint(frame, { x: rect.x, y: rect.y + line, columns: rect.columns, rows: 1 }, { bg })
    }
    if (gutter !== null) {
      drawGutter(area, line, gutter, bg)
    }
    for (const { place, column, cells } of view.columns) {
      const x = gutterColumns + place.x
      const { width } = place
      const { color, italic, text, tail } = fitCell(cells[position] ?? placeholder(theme), width)
      const start = column.align === "right" ? x + width - widthOf(text + tail) : x
      const onCell = current && place.index === grid.column
      const under = !onCell ? bg : focused ? theme.cursor : theme.selection
      if (onCell) {
        paint(frame, { x: rect.x + x, y: rect.y + line, columns: width, rows: 1 }, { bg: under })
      }
      const bright = onCell && focused
      const end = put(area, start, line, text, {
        fg: bright ? theme.onCursor : color,
        bg: under,
        italic,
      })
      put(area, end, line, tail, { fg: bright ? theme.onCursor : theme.muted, bg: under })
    }
  }
  if (grid.rowCount === 0) {
    put(area, gutterColumns, 1, truncate("No rows", rect.columns - gutterColumns), {
      fg: theme.muted,
    })
  }
}

/** Where the cursor is, for the border of the panel: `row 12 of 340 · status`. */
export function gridPosition(grid: Grid): string {
  const { rowCount } = grid
  const row = rowCount === 0 ? 0 : grid.row + 1
  const position = rowCount === null ? `row ${row}` : `row ${row} of ${rowCount}`
  const counting = grid.isCounting ? ["counting the rows…"] : []
  return [position, ...counting, grid.columns[grid.column]?.name ?? ""]
    .filter((part) => part !== "")
    .join(" · ")
}
