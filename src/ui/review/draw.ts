// Draws the review of the queue in a box over the panels.
import { center, type Rect, truncate, wrap } from "tui"
import { countChanges, markOf } from "../changes.ts"
import { drawPosition, drawRows } from "../detail/draw.ts"
import { type Area, drawOverlay, put } from "../draw.ts"
import type { Review, ReviewLine } from "./review.ts"

/** The rows and the columns of the box around its content. */
const frameRows = 2
const frameColumns = 4

/** The columns before the SQL, for the mark of a statement. */
const gutter = 2

/** The widest box: longer rows are hard to read. */
const maxColumns = 120

/** What is said above the SQL. */
function linesAbove({ failure, warnings }: Review, profile: string): readonly ReviewLine[] {
  if (failure !== null) {
    return failure.lines
  }
  const text = `Nothing is written yet. This runs on ${profile}, in one transaction.`
  return [
    { text, tone: "text" },
    ...warnings.map((one): ReviewLine => ({ text: one, tone: "warning" })),
  ]
}

/** Cuts paragraphs to a width, and to a number of rows. */
function layOut(lines: readonly ReviewLine[], columns: number, rows: number): ReviewLine[] {
  const laid = lines.flatMap(({ text, tone }) =>
    wrap(text, columns).map((part): ReviewLine => ({ text: part, tone })),
  )
  if (laid.length <= rows) {
    return laid
  }
  const kept = laid.slice(0, rows)
  return kept.map(({ text, tone }, index) =>
    index < rows - 1 ? { text, tone } : { text: truncate(`${text}…`, columns), tone },
  )
}

/** Draws the overlay, as high as the SQL needs. The two lines at the bottom stay visible. */
export function drawReview(area: Area, review: Review, profile: string): void {
  const { frame, theme, rect } = area
  const { x, y } = rect
  const work: Rect = { x, y, columns: rect.columns, rows: Math.max(0, rect.rows - 2) }
  const columns = Math.min(maxColumns, work.columns - 2)
  const room = columns - frameColumns
  const most = work.rows - frameRows
  const above = layOut(linesAbove(review, profile), room, most >> 1)
  const start = above.length + 1
  const view = review.scroll.show(room - gutter, most - start)
  const box = center(work, columns, start + Math.max(1, view.rows.length) + frameRows)
  const outside: Area = { frame, theme, rect: box }
  const failed = review.failure !== null
  const inside = drawOverlay(
    outside,
    `Review ${countChanges(review.changes.length)}`,
    failed ? theme.error : theme.focus,
  )
  for (const [row, { text, tone }] of above.entries()) {
    put(inside, 0, row, text, { fg: theme[tone], bg: theme.overlay })
  }
  const { rect: content } = inside
  const sql: Area = {
    frame,
    theme,
    rect: {
      x: content.x + gutter,
      y: content.y + start,
      columns: Math.max(0, content.columns - gutter),
      rows: Math.max(0, content.rows - start),
    },
  }
  drawRows(sql, view.rows)
  for (const [row, { place }] of view.rows.entries()) {
    const statement = place.start === 0 ? review.statementAt(place.line) : null
    if (statement !== null) {
      const { sign, color } = review.hasFailed(statement)
        ? { sign: "!", color: theme.error }
        : markOf(statement.kind, theme)
      put(inside, 0, start + row, sign, { fg: color, bg: theme.overlay, bold: true })
    }
  }
  drawPosition(outside, view)
}
