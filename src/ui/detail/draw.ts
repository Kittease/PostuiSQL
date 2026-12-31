// Draws the whole value of a cell in a box over the panels.
import { type Color, center, type Rect, widthOf } from "tui"
import { type Area, drawOverlay, put, putMessage } from "../draw.ts"
import { messageColor, type Theme } from "../theme.ts"
import type { Detail } from "./detail.ts"
import type { Tone } from "./lines.ts"
import type { ValueRow } from "./rows.ts"
import type { ScrollView } from "./scroll.ts"

/** The rows and the columns of the box around the value. */
const frameRows = 2
const frameColumns = 4

/** The widest box: longer rows are hard to read. */
const maxColumns = 120

function colorOf(theme: Theme, tone: Tone, surface: Color): Color {
  switch (tone) {
    case "key":
      return theme.syntax.parameter
    case "string":
      return theme.syntax.string
    case "number":
      return theme.syntax.number
    case "word":
      return theme.syntax.keyword
    case "function":
      return theme.syntax.function
    case "faded":
      return theme.muted
    case "success":
    case "warning":
    case "error":
      return messageColor(theme, tone, surface)
    case "success-mark":
      return theme.success
    case "warning-mark":
      return theme.warning
    case "error-mark":
      return theme.error
    default:
      return theme.text
  }
}

/** Draws the overlay, as high as the value needs. The two lines at the bottom stay visible. */
export function drawDetail(area: Area, detail: Detail): void {
  const { frame, theme, rect } = area
  const { x, y } = rect
  const work: Rect = { x, y, columns: rect.columns, rows: Math.max(0, rect.rows - 2) }
  const columns = Math.min(maxColumns, work.columns - 2)
  const page = work.rows - frameRows
  const { first, rows, count } = detail.show(columns - frameColumns, page)
  const box = center(work, columns, Math.max(1, rows.length) + frameRows)
  const outside: Area = { frame, theme, rect: box }
  const inside = drawOverlay(outside, detail.title)
  if (detail.message !== null) {
    putMessage(inside, detail.message, { fg: theme.muted, bg: theme.overlay })
    return
  }
  drawRows(inside, rows)
  drawPosition(outside, { first, rows, count })
}

/** Draws rows that are laid out, from the top of an area: inside an overlay, or on `background`. */
export function drawRows(area: Area, rows: readonly ValueRow[], background?: Color): void {
  const { theme } = area
  const bg = background ?? theme.overlay
  for (const [line, { indent, spans }] of rows.entries()) {
    let column = indent
    for (const { text, tone } of spans) {
      column = put(area, column, line, text, { fg: colorOf(theme, tone, bg), bg })
    }
  }
}

/** Writes which rows are in view in the bottom border of `box`, unless they all are. */
export function drawPosition(box: Area, { first, rows, count }: ScrollView): void {
  const { theme, rect } = box
  if (count === null || count > rows.length) {
    const end = count === null ? ", more below" : ` of ${count}`
    const position = ` ${first + 1}-${first + rows.length}${end} `
    const start = rect.columns - 2 - widthOf(position)
    put(box, start, rect.rows - 1, position, { bg: theme.overlay, fg: theme.muted })
  }
}
