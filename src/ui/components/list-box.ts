// The box over the panels that shows a list, and below it more about the item under the cursor: for the
// statements of the history and for the sessions of a server.
import { type Color, center, type Rect, truncate, widthOf } from "tui"
import { visible } from "../../core/index.ts"
import { type Area, drawOverlay, put } from "../draw.ts"
import { overlayTheme } from "../theme.ts"

/** The widest box: longer rows are hard to read. */
const maxColumns = 120

/** The columns of the box around its content. */
const frameColumns = 4

/** The two parts of the box, which a line sets apart. */
export interface ListBox {
  /** Where the list is, with what is above it. */
  readonly above: Area
  /** Where the item under the cursor is described: from 2 to 12 rows. */
  readonly below: Area
}

/** The rows of an area from one of them on. */
export function rowsFrom({ frame, theme, rect }: Area, row: number, rows: number): Area {
  const { x, y, columns } = rect
  return { frame, theme, rect: { x, y: y + row, columns, rows: Math.max(0, rows) } }
}

/** How many columns the content of the box has, on a screen of that many columns. */
export function listBoxColumns(screen: number): number {
  return Math.max(0, Math.min(maxColumns, screen - 2) - frameColumns)
}

/**
 * Draws the box, empty. Its size only depends on the screen, whose two last lines stay visible.
 *
 * @param footer written in the bottom border, and cut to its width.
 */
export function drawListBox(
  { frame, theme, rect }: Area,
  title: string,
  footer: string,
  color: Color = theme.muted,
): ListBox {
  const work: Rect = {
    x: rect.x,
    y: rect.y,
    columns: rect.columns,
    rows: Math.max(0, rect.rows - 2),
  }
  const box = center(work, Math.min(maxColumns, work.columns - 2), work.rows - 2)
  const outside: Area = { frame, theme, rect: box }
  const overlay = drawOverlay(outside, title)
  const inside: Area = { frame, theme: overlayTheme(theme), rect: overlay.rect }
  const { columns, rows } = inside.rect
  const described = Math.max(2, Math.min(12, Math.floor(rows / 3)))
  put(inside, 0, rows - described - 1, "─".repeat(columns), { fg: theme.border })
  const shown = ` ${truncate(footer, Math.max(0, columns - 2))} `
  put(outside, box.columns - 2 - widthOf(shown), box.rows - 1, shown, {
    bg: theme.overlay,
    fg: color,
  })
  return {
    above: rowsFrom(inside, 0, rows - described - 1),
    below: rowsFrom(inside, rows - described, described),
  }
}

/** Draws a statement as it was written, from its start. Its last row says when there is more. */
export function drawStatement(area: Area, sql: string): void {
  const { columns, rows } = area.rect
  const lines = sql.split("\n")
  for (const [index, line] of lines.slice(0, rows).entries()) {
    const cut = index === rows - 1 && lines.length > rows
    // The start is enough, whatever the length of the line.
    const start = visible(
      line
        .slice(0, 4 * columns)
        .replaceAll("\t", "  ")
        .trimEnd(),
    )
    put(area, 0, index, cut ? `${truncate(start, columns - 2)} …` : truncate(start, columns))
  }
}
