// Draws the history over the panels: what is typed, the statements that match, and the whole of the
// one under the cursor.
import { truncate, widthOf } from "tui"
import { visible } from "../../core/index.ts"
import { drawListBox, drawStatement, rowsFrom } from "../components/list-box.ts"
import { drawList, putLabel, type RowArea } from "../components/list-view.ts"
import { drawSearchLine } from "../components/search-line.ts"
import { type Area, put } from "../draw.ts"
import { writeDuration } from "../duration.ts"
import type { HistoryEntry } from "./entries.ts"
import type { HistoryPicker } from "./history.state.ts"
import { pickedRow } from "./history.ts"

/** The columns of the time on the right of a row: `59 min ago`. */
const ageColumns = 10

/** Writes how long ago something was: `just now`, `5 min ago`, `3 h ago`, `12 d ago`. */
export function writeAge(ms: number): string {
  const minutes = Math.floor(ms / 60_000)
  if (minutes < 1) {
    return "just now"
  }
  if (minutes < 60) {
    return `${minutes} min ago`
  }
  const hours = Math.floor(minutes / 60)
  return hours < 24 ? `${hours} h ago` : `${Math.floor(hours / 24)} d ago`
}

/** How a statement ended: `UPDATE 3 in 12 ms`, `failed in 3 ms: syntax error`. */
export function writeOutcome({ outcome, detail, durationMs }: HistoryEntry): string {
  const time = writeDuration(durationMs)
  if (outcome === "done") {
    return `${visible(detail)} in ${time}`
  }
  if (outcome === "cancelled") {
    return `cancelled after ${time}`
  }
  return detail === "" ? `failed in ${time}` : `failed in ${time}: ${visible(detail)}`
}

/** Draws how the statement ended, then the statement as it was written. */
function drawPicked(area: Area, entry: HistoryEntry, now: number): void {
  const { theme, rect } = area
  const ended = `${writeOutcome(entry)} · ${writeAge(now - entry.at)}`
  const fg = entry.outcome === "failed" ? theme.error : theme.muted
  put(area, 0, 0, truncate(ended, rect.columns), { fg })
  drawStatement(rowsFrom(area, 1, rect.rows - 1), entry.sql)
}

/** Draws the overlay. Its size does not depend on what matches. The two last lines stay visible. */
export function drawHistory(area: Area, picker: HistoryPicker, now: number): void {
  const { list, rows, pattern, profile } = picker
  const count = `${list.items.length} of ${rows.length}`
  const { above, below } = drawListBox(area, `History of ${visible(profile)}`, count)
  const drawRow = (row: RowArea) => {
    const { entry } = rows.at(Number(row.item.id)) ?? {}
    if (entry === undefined) {
      return
    }
    const wide = row.rect.columns
    // A mark too, so that the cursor does not depend on colours.
    put(row, 0, 0, row.item.id === list.items[list.visible[list.cursor] ?? 0]?.id ? "›" : " ")
    const age = writeAge(now - entry.at)
    put(row, wide - widthOf(age), 0, age, { fg: row.theme.muted })
    const note = entry.outcome === "done" ? "" : ` ${entry.outcome}`
    const end = wide - ageColumns - 1 - widthOf(note)
    put(row, end, 0, note, { fg: entry.outcome === "failed" ? row.theme.error : row.theme.muted })
    putLabel(row, 2, end - 2)
  }
  drawList(rowsFrom(above, 1, above.rect.rows - 1), list, {
    focused: true,
    empty: "No statement matches. Erase some of the text to see more.",
    drawRow,
  })
  const row = pickedRow(picker)
  if (row !== null) {
    drawPicked(below, row.entry, now)
  }
  drawSearchLine(rowsFrom(above, 0, 1), pattern, list.items.length === 0)
}
