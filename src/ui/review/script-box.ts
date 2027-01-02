// The box that shows SQL before it runs, with what there is to say above it: for the queued changes and
// for a change of structure.
import { type Color, center, type Rect, truncate, wrap } from "tui"
import { type ServerError, visible } from "../../core/index.ts"
import { drawPosition, drawRows } from "../detail/draw.ts"
import { type Area, drawOverlay, put } from "../draw.ts"
import type { Script } from "./script.ts"

/** The rows and the columns of the box around its content. */
const frameRows = 2
const frameColumns = 4

/** The columns before the SQL, for the mark of a statement. */
const gutter = 2

/** The widest box: longer rows are hard to read. */
const maxColumns = 120

/** A paragraph above the SQL. */
export interface ReviewLine {
  readonly text: string
  readonly tone: "text" | "warning" | "error"
}

/** A sign before the first line of a statement. */
export interface ScriptMark {
  readonly sign: string
  readonly color: Color
}

/** What the box shows. */
export interface ScriptBox {
  readonly title: string
  /** Whether the border says that something went wrong. */
  readonly failed: boolean
  /** They never take more than half of the box. */
  readonly above: readonly ReviewLine[]
  readonly script: Script
  /** The mark of a statement, by its place in the script, or null for none. */
  readonly markOf: (index: number) => ScriptMark | null
}

/**
 * Why the server refused, as paragraphs: its message, then its detail and its hint.
 *
 * @param end added after the message, which then ends as a sentence.
 */
export function refusalLines(message: string, error: ServerError | null, end = ""): ReviewLine[] {
  const said = message.replace(/\s+/g, " ").trim()
  const sentence = /[.!?]$/.test(said) ? said : `${said}.`
  const lines: ReviewLine[] = [{ text: visible(sentence + end), tone: "error" }]
  for (const [name, text] of [
    ["Detail", error?.detail ?? null],
    ["Hint", error?.hint ?? null],
  ] as const) {
    if (text !== null) {
      lines.push({ text: visible(`${name}: ${text.replace(/\s+/g, " ")}`), tone: "text" })
    }
  }
  return lines
}

/** Cuts paragraphs to a width, and to a number of rows. */
export function layOut(lines: readonly ReviewLine[], columns: number, rows: number): ReviewLine[] {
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

/** Draws the box over the panels, as high as the SQL needs. The two lines at the bottom stay visible. */
export function drawScriptBox(
  area: Area,
  { title, failed, above: lines, script, markOf }: ScriptBox,
): void {
  const { frame, theme, rect } = area
  const { x, y } = rect
  const work: Rect = { x, y, columns: rect.columns, rows: Math.max(0, rect.rows - 2) }
  const columns = Math.min(maxColumns, work.columns - 2)
  const room = columns - frameColumns
  const most = work.rows - frameRows
  const above = layOut(lines, room, most >> 1)
  const start = above.length + 1
  const view = script.scroll.show(room - gutter, most - start)
  const box = center(work, columns, start + Math.max(1, view.rows.length) + frameRows)
  const outside: Area = { frame, theme, rect: box }
  const inside = drawOverlay(outside, title, failed ? theme.error : theme.focus)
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
    const index = place.start === 0 ? script.indexAt(place.line) : -1
    const mark = index < 0 ? null : markOf(index)
    if (mark !== null) {
      put(inside, 0, start + row, mark.sign, { fg: mark.color, bg: theme.overlay, bold: true })
    }
  }
  drawPosition(outside, view)
}
