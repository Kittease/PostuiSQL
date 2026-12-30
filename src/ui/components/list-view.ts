// Draws a list. Only the rows in view are looked at, so a frame costs the same whatever the
// length of the list.
import { drawMatches, paint, type Rect, type StyleInput, truncate, widthOf } from "tui"
import { type Area, put, putMessage, styleOn } from "../draw.ts"
import { clustersOf } from "../editor/graphemes.ts"
import { cursorTheme, selectionTheme } from "../theme.ts"
import { type ListItem, type ListState, offsetFor } from "./list.ts"

/**
 * One row to draw. Its rect starts after the indentation and the fold mark, and its theme has the
 * colours to use on its background, the cursor included.
 */
export interface RowArea extends Area {
  readonly item: ListItem
  /** The place of the item in the items of the list. */
  readonly index: number
  /** What the list searches for, or an empty string. `putLabel` highlights it. */
  readonly pattern: string
}

/** How a list is drawn. */
export interface ListLook {
  /** Whether the list has the focus. */
  readonly focused: boolean
  /** A sentence to show in place of the rows when there is no item. */
  readonly empty: string
  /** Draws a row that is not a header. `drawLabel` draws only its label. */
  readonly drawRow: (row: RowArea) => void
}

/** The columns each level of a tree is moved by, which are also those of a fold mark. */
const indent = 2

/**
 * Writes the label of a row from a column on, cut to that many columns, with what the search
 * matches highlighted. Returns the column after it.
 */
export function putLabel(
  row: RowArea,
  column: number,
  columns: number,
  style: StyleInput = {},
): number {
  const { frame, theme, rect, item, pattern } = row
  const label = truncate(item.label, Math.max(0, columns))
  const whole = styleOn(theme, style)
  const x = rect.x + column
  const match = { fg: theme.onAccent, bg: theme.match }
  return drawMatches(frame, x, rect.y, label, pattern, whole, rect, match) - rect.x
}

/** Draws a row that is only its label. */
export function drawLabel(row: RowArea): void {
  putLabel(row, 0, row.rect.columns)
}

/** The end of a text, in at most that many columns. */
function endOf(text: string, columns: number): string {
  const clusters = clustersOf(text)
  while (clusters.length > 0 && widthOf(clusters.join("")) > columns) {
    clusters.shift()
  }
  return clusters.join("")
}

/** Draws what is typed after `/`, with the cursor of the terminal at its end. */
function drawSearch(area: Area, { search }: ListState): void {
  const { frame, theme, rect } = area
  const note = search.missed ? " no match" : ""
  const room = Math.max(0, rect.columns - 2 - widthOf(note))
  const end = put(area, 0, 0, `/${endOf(search.pattern, room)}`)
  put(area, rect.columns - widthOf(note), 0, note, { fg: theme.error })
  frame.cursor = { x: rect.x + end, y: rect.y }
}

/** The part of a rect from one of its rows on, that many rows high. */
function rowsOf(rect: Rect, row: number, rows: number): Rect {
  return { x: rect.x, y: rect.y + row, columns: rect.columns, rows }
}

function drawItem(area: Area, list: ListState, row: number, look: ListLook): void {
  const { frame, rect } = area
  const index = list.visible[row] ?? 0
  const item = list.items[index]
  if (item === undefined) {
    return
  }
  const current = row === list.cursor
  const theme = !current
    ? area.theme
    : look.focused
      ? cursorTheme(area.theme)
      : selectionTheme(area.theme)
  if (current) {
    paint(frame, rect, { bg: theme.background, fg: theme.text })
  }
  const line: Area = { frame, theme, rect }
  let column = item.depth * indent
  if (item.kind === "header") {
    const title = truncate(item.label, Math.max(0, rect.columns - column))
    put(line, column, 0, title, { fg: theme.muted, italic: true })
    return
  }
  if (item.kind === "branch") {
    put(line, column, 0, list.folded.has(item.id) ? "▸" : "▾")
    column += indent
  }
  const columns = Math.max(0, rect.columns - column)
  const inner = { x: rect.x + column, y: rect.y, columns, rows: 1 }
  look.drawRow({ frame, theme, rect: inner, item, index, pattern: list.search.pattern })
}

/**
 * Draws the rows in view, and below them what is typed after `/`. It keeps the size of the view
 * and its first row in the list, for the next moves.
 */
export function drawList(area: Area, list: ListState, look: ListLook): void {
  const { frame, theme, rect } = area
  const typing = list.search.origin !== null
  const rows = Math.max(0, rect.rows - (typing ? 1 : 0))
  list.rows = rows
  list.offset = offsetFor(list, rows)
  const end = Math.min(rows, list.visible.length - list.offset)
  for (let row = 0; row < end; row++) {
    const line: Area = { frame, theme, rect: rowsOf(rect, row, 1) }
    drawItem(line, list, list.offset + row, look)
  }
  if (list.items.length === 0) {
    putMessage({ frame, theme, rect: rowsOf(rect, 0, rows) }, look.empty)
  }
  if (typing) {
    drawSearch({ frame, theme, rect: rowsOf(rect, rows, 1) }, list)
  }
}
