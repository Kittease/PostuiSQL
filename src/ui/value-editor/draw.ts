// Draws the value being edited in a box over the panels.
import { center, type Rect, truncate, wrap } from "tui"
import { visible } from "../../core/index.ts"
import { type Area, drawOverlay, put } from "../draw.ts"
import { recordingText } from "../editor/play.ts"
import { drawEditor } from "../editor/view.ts"
import { isTypingCommand } from "../focus.ts"
import type { AppState } from "../state.ts"
import { overlayTheme } from "../theme.ts"
import type { ValueEditor } from "./value-editor.ts"

/** The widest and the highest box. */
const maxColumns = 120
const maxRows = 40

/** The most rows that say why a value was refused. */
const maxProblemRows = 3

function titleOf(value: ValueEditor): string {
  const { column, codec } = value.target
  const special = value.special === null ? "" : ` · ${value.special}`
  const recorded = recordingText(value.editor.vim)
  const end = `${value.modified ? " [+]" : ""}${recorded === "" ? "" : ` · ${recorded}`}`
  return `${visible(column.name)} · ${codec.typeName}${special}${end}`
}

/** Writes why the value was refused at the bottom of the area. Returns how many rows that takes. */
function drawProblem(area: Area, problem: string): number {
  const { rect, theme } = area
  const columns = Math.max(1, rect.columns)
  const lines = wrap(visible(problem), columns)
  const rows = Math.min(lines.length, maxProblemRows, Math.max(0, rect.rows - 1))
  for (const [row, line] of lines.slice(0, rows).entries()) {
    const isCut = row === rows - 1 && lines.length > rows
    const shown = truncate(isCut ? `${line}…` : line, columns)
    put(area, 0, rect.rows - rows + row, shown, { fg: theme.error })
  }
  return rows
}

/** Draws the overlay. The two lines at the bottom stay visible: commands are typed there. */
export function drawValueEditor(screen: Area, state: AppState, value: ValueEditor): void {
  const { frame, rect } = screen
  const { x, y } = rect
  const typedCursor = frame.cursor
  const work: Rect = { x, y, columns: rect.columns, rows: Math.max(0, rect.rows - 2) }
  const box = center(work, Math.min(maxColumns, work.columns - 2), Math.min(maxRows, work.rows - 2))
  const theme = overlayTheme(screen.theme)
  const outside: Area = { frame, theme, rect: box }
  const inside = drawOverlay(outside, titleOf(value))
  put(outside, 2, box.rows - 1, " :w queue · :q cancel ", { fg: theme.muted })

  const { problem, editor } = value
  const used = problem === null ? 0 : drawProblem(inside, problem)
  const { x: left, y: top, columns, rows } = inside.rect
  const text: Rect = { x: left, y: top, columns, rows: Math.max(0, rows - used) }
  drawEditor({ frame, theme, rect: text }, editor, true)
  if (isTypingCommand(state) || editor.vim.prompt !== undefined) {
    // What is typed is on the last line of the screen, and so is the cursor.
    frame.cursor = typedCursor
  }
}
