// The list of the last messages, over the panels.
import { center, type Rect } from "tui"
import { visible } from "../../core/index.ts"
import { drawPosition, drawRows } from "../detail/draw.ts"
import { type Line, type LineReader, type Tone, tab } from "../detail/lines.ts"
import { WrappedRows } from "../detail/rows.ts"
import { RowScroll } from "../detail/scroll.ts"
import { type Area, drawOverlay, putMessage } from "../draw.ts"
import { writeTime } from "../duration.ts"
import type { AppState } from "../state.ts"
import type { LoggedMessage } from "./log.ts"

/** The name of the list in the contexts of the keymap. */
export const messagesComponent = "messages"

/** The columns of the time and of the space after it. */
const timeColumns = 10

/** The rows and the columns of the box around the messages. */
const frameRows = 2
const frameColumns = 4

/** The widest box: longer rows are hard to read. */
const maxColumns = 120

function toneOf({ level }: LoggedMessage): Tone {
  return level === "info" ? "plain" : level
}

/** The time has the colour of the level, for the themes where the message itself cannot. */
function toneOfTime({ level }: LoggedMessage): Tone {
  switch (level) {
    case "success":
      return "success-mark"
    case "warning":
      return "warning-mark"
    case "error":
      return "error-mark"
    default:
      return "faded"
  }
}

/** A message as lines: the time is before the first one, and the others start below its text. */
function linesOf(logged: LoggedMessage): Line[] {
  const { at, message } = logged
  const tone = toneOf(logged)
  const time = (at === null ? "" : writeTime(at)).padEnd(timeColumns)
  return message.split(/\r?\n/).map((text, index): Line => {
    const written = { text: visible(text.replaceAll("\t", tab)), tone }
    return index === 0
      ? {
          indent: 0,
          hanging: timeColumns,
          spans: [{ text: time, tone: toneOfTime(logged) }, written],
        }
      : { indent: timeColumns, hanging: timeColumns, spans: [written] }
  })
}

/** Reads messages, the oldest one first. */
class MessageLines implements LineReader {
  readonly #lines: readonly Line[]
  #next = 0

  constructor(messages: readonly LoggedMessage[]) {
    this.#lines = messages.flatMap(linesOf)
  }

  next(): Line | null {
    if (this.#next >= this.#lines.length) {
      return null
    }
    const line = this.#lines[this.#next]
    this.#next++
    return line ?? null
  }
}

/** Opens the list on the newest message, which is the last one. */
export function openMessages({ messages }: AppState): void {
  const logged = messages.log.messages
  const length = logged.reduce((sum, { message }) => sum + message.length, 0)
  const scroll = new RowScroll(length, (width) => new WrappedRows(new MessageLines(logged), width))
  scroll.goTo(Number.POSITIVE_INFINITY)
  messages.opened = scroll
}

/** Draws the list, as high as the messages need. The lines at the bottom stay visible. */
export function drawMessages(area: Area, scroll: RowScroll): void {
  const { frame, theme, rect } = area
  const { x, y } = rect
  const work: Rect = { x, y, columns: rect.columns, rows: Math.max(0, rect.rows - 2) }
  const columns = Math.min(maxColumns, work.columns - 2)
  const view = scroll.show(columns - frameColumns, work.rows - frameRows)
  const box = center(work, columns, Math.max(1, view.rows.length) + frameRows)
  const outside: Area = { frame, theme, rect: box }
  const inside = drawOverlay(outside, "Messages")
  if (view.count === 0) {
    putMessage(inside, "There has been no message yet.", { fg: theme.muted, bg: theme.overlay })
    return
  }
  drawRows(inside, view.rows)
  drawPosition(outside, view)
}
