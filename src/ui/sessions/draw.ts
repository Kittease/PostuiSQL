// Draws the sessions of the server over the panels: the list, and more about the one under the cursor.
import { truncate, widthOf } from "tui"
import { drawListBox, drawStatement, rowsFrom } from "../components/list-box.ts"
import { drawList, putLabel } from "../components/list-view.ts"
import { plural } from "../copy/writer.ts"
import { type Area, put } from "../draw.ts"
import { writeTime } from "../duration.ts"
import { layOut, type ReviewLine } from "../review/script-box.ts"
import { describeSession, secretStatement } from "./rows.ts"
import type { SessionRow, SessionsView } from "./sessions.state.ts"
import { pickedSession } from "./sessions.ts"

/** From how many columns on there is room for whole words. */
const wideColumns = 100

/** What the bottom border says: how many sessions there are, or why they could not be read. */
function footerOf({ list, rows, readAt, failure }: SessionsView, columns: number): string {
  if (readAt === null) {
    return failure === null ? "reading" : "not read"
  }
  const time = ` · ${writeTime(readAt)}`
  if (failure !== null) {
    return truncate(failure, Math.max(0, columns - widthOf(time))) + time
  }
  const waiting = rows.filter(({ session }) => session.state === "waiting").length
  const wait = waiting === 0 ? "" : ` · ${waiting} ${waiting === 1 ? "waits" : "wait"}`
  return plural(list.items.length, "session") + wait + time
}

/** What is said above the list: which connection reads it, and what the account cannot see. */
function notesOf({ own, refusal, missing }: SessionsView): ReviewLine[] {
  const notes: ReviewLine[] = []
  if (own === null && refusal !== null) {
    const text = `No second connection: ${refusal} Yours reads the list while nothing runs in it.`
    notes.push({ text, tone: "warning" })
  }
  if (missing !== null) {
    notes.push({ text: missing, tone: "warning" })
  }
  return notes
}

/** Joins what is said about a session into lines, without cutting a part that fits in one. */
function joinParts(parts: readonly string[], columns: number): string[] {
  const lines: string[] = []
  for (const part of parts) {
    const last = lines.at(-1)
    const joined = last === undefined ? part : `${last} · ${part}`
    if (last !== undefined && widthOf(joined) <= columns) {
      lines[lines.length - 1] = joined
    } else {
      lines.push(truncate(part, columns))
    }
  }
  return lines
}

/** Draws what there is to say about the session under the cursor, then its statement. */
function drawPicked(area: Area, row: SessionRow, now: number, own: number | null): void {
  const { theme, rect } = area
  const { columns, rows } = rect
  const parts = describeSession(row.session, now, own, columns >= wideColumns)
  const lines = joinParts(parts, columns).slice(0, rows - 1)
  for (const [index, line] of lines.entries()) {
    put(area, 0, index, line, { fg: theme.muted })
  }
  const start = lines.length + (rows > 8 ? 1 : 0)
  const statement = rowsFrom(area, start, rows - start)
  if (row.sql !== null) {
    drawStatement(statement, row.sql)
  } else if (row.session.statement !== null) {
    put(statement, 0, 0, truncate(secretStatement, columns), { fg: theme.muted })
  }
}

/**
 * Draws the overlay. The two last lines of the screen stay visible.
 *
 * @param name what the connection is called.
 * @param own the number of the session that the user works in.
 */
export function drawSessions(
  area: Area,
  view: SessionsView,
  name: string,
  now: number,
  own: number | null,
): void {
  const { list, failure, readAt } = view
  const color = failure === null ? area.theme.muted : area.theme.error
  const footer = footerOf(view, view.columns - 2)
  const { above, below } = drawListBox(area, `Sessions of ${name}`, footer, color)
  const { columns, rows } = above.rect
  const notes = layOut(notesOf(view), columns, Math.floor(rows / 3))
  for (const [index, { text, tone }] of notes.entries()) {
    put(above, 0, index, text, { fg: above.theme[tone] })
  }
  const picked = pickedSession(view)
  let top = notes.length
  if (list.items.length > 0) {
    put(above, 2, top, truncate(view.header, Math.max(0, columns - 2)), { fg: above.theme.muted })
    top++
  }
  const none = readAt === null ? "Reading the sessions…" : "Nobody else is connected."
  drawList(rowsFrom(above, top, rows - top), list, {
    focused: true,
    empty: failure !== null && readAt === null ? failure : none,
    drawRow: (row) => {
      // A mark too, so that the cursor does not depend on colours.
      put(row, 0, 0, row.item.id === picked?.id ? "›" : " ")
      putLabel(row, 2, row.rect.columns - 2)
    },
  })
  if (picked !== null) {
    drawPicked(below, picked, now, own)
  }
}
