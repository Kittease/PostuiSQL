// Draws the value being typed over its cell, and what is wrong with it below.
import { paint, type Rect, truncate, widthOf, wrap } from "tui"
import { visible } from "../../core/index.ts"
import { placePopup } from "../components/suggestion-list.ts"
import { type Area, put } from "../draw.ts"
import { clustersOf } from "../editor/graphemes.ts"
import type { AppState } from "../state.ts"
import { overlayTheme } from "../theme.ts"
import type { CellEditor } from "./cell-editor.ts"

/** How much is read on each side of the cursor: more than any screen shows. */
const readUnits = 4000

/** The widest a message gets before it goes on the next line. */
const maxMessage = 60

/** The part of a text around the cursor. */
export interface TextView {
  readonly before: string
  readonly after: string
}

/** The start of a list of clusters, as it is drawn, in at most that many columns. */
function take(clusters: readonly string[], room: number): string[] {
  const taken: string[] = []
  let used = 0
  for (const cluster of clusters) {
    const shown = visible(cluster)
    used += widthOf(shown)
    if (used > room) {
      break
    }
    taken.push(shown)
  }
  return taken
}

/**
 * Picks what to show of a text in that many columns: all of it when it fits, or else what is around
 * the cursor. A column is kept for the cursor after the text.
 */
export function viewText(text: string, cursor: number, columns: number): TextView {
  const room = Math.max(0, columns - 1)
  const left = clustersOf(text.slice(Math.max(0, cursor - readUnits), cursor)).reverse()
  const right = clustersOf(text.slice(cursor, cursor + readUnits))
  const wantedRight = widthOf(take(right, room).join(""))
  // Half for each side, and what one does not need for the other.
  const before = take(left, Math.max(Math.ceil(room / 2), room - wantedRight))
    .reverse()
    .join("")
  return { before, after: take(right, room - widthOf(before)).join("") }
}

/** Where the field goes: over its cell, and as much wider as the text needs. */
function placeField(cell: Rect, around: Rect, wanted: number): Rect {
  const columns = Math.min(around.columns, Math.max(cell.columns, wanted))
  const x = Math.max(around.x, Math.min(cell.x, around.x + around.columns - columns))
  return { x, y: cell.y, columns, rows: 1 }
}

function drawProblem(area: Area, field: Rect, around: Rect, problem: string): void {
  const { frame, theme } = area
  const room = Math.max(1, Math.min(around.columns, maxMessage) - 2)
  const lines = wrap(visible(problem), room)
  const bottom = around.y + around.rows
  const { y, rows } = placePopup(field.y, lines.length, around.y, bottom)
  const columns = Math.min(around.columns, Math.max(...lines.map(widthOf)) + 2)
  const x = Math.min(field.x, around.x + around.columns - columns)
  const rect: Rect = { x, y, columns, rows }
  paint(frame, rect, { bg: theme.background })
  for (const [row, line] of lines.slice(0, rows).entries()) {
    const isCut = row === rows - 1 && lines.length > rows
    const shown = truncate(isCut ? `${line}…` : line, room)
    put({ frame, theme, rect }, 1, row, shown, { fg: theme.error })
  }
}

/** The word that stands for what the cell holds instead of a text, or null. */
function wordOf({ special }: CellEditor, nullText: string): string | null {
  return special === null ? null : special === "null" ? visible(nullText) : "DEFAULT"
}

function drawField(area: Area, field: Rect, editor: CellEditor, word: string | null): void {
  const { frame, theme } = area
  const inField: Area = { frame, theme, rect: field }
  // Underlined, because a theme can have the same colour for the field and what is around.
  paint(frame, field, { bg: theme.background, fg: theme.text, underline: true })
  const { text, cursor } = editor
  if (word !== null) {
    const style = { fg: theme.muted, italic: true, underline: true }
    put(inField, 0, 0, truncate(word, field.columns), style)
    frame.cursor = { x: field.x, y: field.y, shape: "bar" }
    return
  }
  const { before, after } = viewText(text, cursor, field.columns)
  const at = put(inField, 0, 0, before, { underline: true })
  put(inField, at, 0, after, { underline: true })
  frame.cursor = { x: field.x + at, y: field.y, shape: "bar" }
}

/** Draws the cell being edited, if there is one and if the grid drew its cell. */
export function drawCellEditor(screen: Area, state: AppState): void {
  const { cellEditor: editor, grid, settings } = state
  const place = grid?.cursorPlace ?? null
  if (editor === null || place === null) {
    return
  }
  const { cell, around } = place
  const area: Area = { frame: screen.frame, theme: overlayTheme(screen.theme), rect: screen.rect }
  const { before, after } = viewText(editor.text, editor.cursor, around.columns)
  const word = wordOf(editor, settings.ui.nullText)
  const field = placeField(cell, around, widthOf(word ?? before + after) + 1)
  drawField(area, field, editor, word)
  if (editor.problem !== null) {
    drawProblem(area, field, around, editor.problem)
  }
}
