// Draws the filter builder in a box over the panels.
import { center, type Rect, widthOf } from "tui"
import { drawList, putLabel, type RowArea } from "../components/list-view.ts"
import { type Area, drawOverlay, put } from "../draw.ts"
import { overlayTheme } from "../theme.ts"
import type { FilterBuilder } from "./builder.ts"

/** The rows and the columns of the box around its content. */
const frameRows = 2
const frameColumns = 4

/** The widest box: longer rows are hard to read. */
const maxColumns = 100
const minColumns = 60

/** The columns before a condition: the mark of the cursor, then `where` or `and`. */
const gutter = 8

/** Draws the overlay, as high as the list needs. The two lines at the bottom stay visible. */
export function drawBuilder(area: Area, { list }: FilterBuilder): void {
  const { frame, theme, rect } = area
  const { x, y } = rect
  const work: Rect = { x, y, columns: rect.columns, rows: Math.max(0, rect.rows - 2) }
  const longest = Math.max(0, ...list.items.map(({ label }) => widthOf(label)))
  const wished = Math.max(minColumns, Math.min(maxColumns, longest + gutter + frameColumns))
  const rows = Math.min(Math.max(1, list.items.length) + frameRows, work.rows - 2)
  const box = center(work, Math.min(wished, work.columns - 2), rows)
  const overlay = drawOverlay({ frame, theme, rect: box }, "Filter builder")
  const drawRow = (row: RowArea) => {
    // A mark too, so that the cursor does not depend on colours.
    put(row, 0, 0, row.index === list.visible[list.cursor] ? "›" : " ")
    put(row, 2, 0, row.index === 0 ? "where" : "and", { fg: row.theme.muted })
    putLabel(row, gutter, row.rect.columns - gutter)
  }
  drawList({ frame, theme: overlayTheme(theme), rect: overlay.rect }, list, {
    focused: true,
    empty: "No condition: every row is shown. Press a to add one.",
    drawRow,
  })
}
