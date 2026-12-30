// Draws the history over the panels: what is typed, the statements that match, and the whole of the
// one under the cursor.
import { center, type Rect, truncate, widthOf } from "tui"
import { visible } from "../../core/index.ts"
import { drawList, putLabel, type RowArea } from "../components/list-view.ts"
import { drawSearchLine } from "../components/search-line.ts"
import { type Area, drawOverlay, put } from "../draw.ts"
import { writeDuration } from "../duration.ts"
import { overlayTheme } from "../theme.ts"
import type { HistoryEntry } from "./entries.ts"
import type { HistoryPicker } from "./history.state.ts"
import { pickedRow } from "./history.ts"

/** The widest box: longer rows are hard to read. */
const maxColumns = 120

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

/** The rows of an area from one of them on. */
function rowsFrom({ frame, theme, rect }: Area, row: number, rows: number): Area {
  const { x, y, columns } = rect
  return { frame, theme, rect: { x, y: y + row, columns, rows: Math.max(0, rows) } }
}

/** Draws the statement as it was written, and how it ended. */
function drawPicked(area: Area, entry: HistoryEntry, now: number): void {
  const { theme, rect } = area
  const { columns, rows } = rect
  const ended = `${writeOutcome(entry)} · ${writeAge(now - entry.at)}`
  const fg = entry.outcome === "failed" ? theme.error : theme.muted
  put(area, 0, 0, truncate(ended, columns), { fg })
  const lines = entry.sql.split("\n")
  const shown = rows - 1
  for (const [index, line] of lines.slice(0, shown).entries()) {
    const cut = index === shown - 1 && lines.length > shown
    // The start is enough, whatever the length of the line.
    const start = visible(
      line
        .slice(0, 4 * columns)
        .replaceAll("\t", "  ")
        .trimEnd(),
    )
    put(area, 0, index + 1, cut ? `${truncate(start, columns - 2)} …` : truncate(start, columns))
  }
}

/** Draws the overlay. Its size does not depend on what matches. The two last lines stay visible. */
export function drawHistory(area: Area, picker: HistoryPicker, now: number): void {
  const { frame, theme, rect } = area
  const { list, rows, pattern, profile } = picker
  const { x, y } = rect
  const work: Rect = { x, y, columns: rect.columns, rows: Math.max(0, rect.rows - 2) }
  const box = center(work, Math.min(maxColumns, work.columns - 2), work.rows - 2)
  const outside: Area = { frame, theme, rect: box }
  const overlay = drawOverlay(outside, `History of ${visible(profile)}`)
  const inside: Area = { frame, theme: overlayTheme(theme), rect: overlay.rect }
  const { columns, rows: height } = inside.rect
  // The outcome, then some lines of the statement, below a line that sets them apart.
  const picked = Math.max(2, Math.min(12, Math.floor(height / 3)))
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
  drawList(rowsFrom(inside, 1, height - picked - 2), list, {
    focused: true,
    empty: "No statement matches. Erase some of the text to see more.",
    drawRow,
  })
  put(inside, 0, height - picked - 1, "─".repeat(columns), { fg: theme.border })
  const row = pickedRow(picker)
  if (row !== null) {
    drawPicked(rowsFrom(inside, height - picked, picked), row.entry, now)
  }
  drawSearchLine(rowsFrom(inside, 0, 1), pattern, list.items.length === 0)
  const count = ` ${list.items.length} of ${rows.length} `
  put(outside, box.columns - 2 - widthOf(count), box.rows - 1, count, {
    bg: theme.overlay,
    fg: theme.muted,
  })
}
