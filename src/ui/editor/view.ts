// Draws an editor: line numbers, coloured text, selection, matches and cursor.
import { type Color, clusterAt, clusterEnd, clusterWidth, paint } from "tui"
import { type Area, put } from "../draw.ts"
import type { Theme } from "../theme.ts"
import type { Range } from "./buffer.ts"
import type { EditorScroll, EditorState } from "./editor.ts"
import { cellAt, indexAt } from "./graphemes.ts"
import type { SyntaxSpan } from "./highlight.ts"

/** The digits there is always room for, so that the text rarely moves when lines are added. */
const minimumDigits = 3

/** The columns of the line numbers, with the space that follows them. */
export function gutterColumns(lineCount: number): number {
  return Math.max(minimumDigits, String(lineCount).length) + 1
}

/** The cells to keep in view: where the cursor is, and how wide the character under it is. */
interface CursorCell {
  readonly line: number
  readonly cell: number
  readonly width: number
}

/**
 * Where to scroll so that the cursor is in view, moving as little as possible. Going left past the
 * edge shows half a screen before the cursor, or a short line below a long one would seem empty.
 */
export function scrolledTo(
  { top, left }: EditorScroll,
  cursor: CursorCell,
  view: { readonly columns: number; readonly rows: number },
  lineCount: number,
): EditorScroll {
  const { line, cell, width } = cursor
  const lowest = Math.max(0, lineCount - view.rows)
  const lastCell = cell + Math.max(1, Math.min(width, view.columns)) - 1
  return {
    top: Math.min(lowest, Math.max(line - view.rows + 1, Math.min(top, line))),
    left:
      cell < left
        ? Math.max(0, cell - (view.columns >> 1))
        : Math.max(left, lastCell - view.columns + 1),
  }
}

/** The columns of `line` that a range covers: `end` is past the last one when it goes on below. */
function columnsOn(range: Range, line: number): { start: number; end: number } | undefined {
  const { start, end } = range
  if (line < start.line || line > end.line) {
    return undefined
  }
  return {
    start: line === start.line ? start.column : 0,
    end: line === end.line ? end.column : Number.POSITIVE_INFINITY,
  }
}

/** How a character is drawn. Without a background, it has the one of its line. */
interface Look {
  readonly fg: Color
  readonly bg: Color | null
  readonly bold: boolean
  readonly italic: boolean
}

function lookOf(theme: Theme, span: SyntaxSpan | undefined, selected: boolean, found: boolean) {
  const syntax = span?.syntax
  const look: Look = {
    fg:
      found && !selected
        ? theme.onAccent
        : syntax === undefined
          ? theme.text
          : theme.syntax[syntax],
    bg: selected ? theme.selection : found ? theme.match : null,
    bold: syntax === "keyword",
    italic: syntax === "comment",
  }
  return look
}

function sameLook(a: Look, b: Look): boolean {
  return a.fg === b.fg && a.bg === b.bg && a.bold === b.bold && a.italic === b.italic
}

/** Draws the text of one line in an area of one row, from the cell `left` on. */
function drawText(area: Area, editor: EditorState, line: number, left: number, base: Color): void {
  const { theme, rect } = area
  const { buffer } = editor.vim
  const text = buffer.lines[line] ?? ""
  const spans = editor.highlighter.spans(buffer.lines, line)
  const matches = editor.vim.matchesIn(line)
  const { selection } = buffer
  const selected = selection === undefined ? undefined : columnsOn(selection, line)
  const isSelected = (column: number) =>
    selected !== undefined && column >= selected.start && column < selected.end

  let run = ""
  let runCell = 0
  let runLook: Look | null = null
  const flush = () => {
    if (runLook !== null) {
      const { fg, bg, bold, italic } = runLook
      put(area, runCell - left, 0, run, { fg, bg: bg ?? base, bold, italic })
    }
  }

  let index = 0
  let cell = 0
  let column = 0
  let span = 0
  while (index < text.length && cell < left + rect.columns) {
    const cluster = clusterAt(text, index)
    const end = clusterEnd(cluster)
    while ((spans[span]?.end ?? Number.POSITIVE_INFINITY) <= index) {
      span++
    }
    // A wide character cut by the left edge is left out: half of it cannot be drawn.
    if (cell >= left) {
      const current = spans[span]
      const covering = current !== undefined && current.start <= index ? current : undefined
      const at = column
      const found = matches.some((match) => at >= match.start.column && at < match.end.column)
      const look = lookOf(theme, covering, isSelected(column), found)
      if (runLook === null || !sameLook(runLook, look)) {
        flush()
        run = ""
        runCell = cell
        runLook = look
      }
      run += text.slice(index, end)
    }
    index = end
    cell += clusterWidth(cluster)
    column++
  }
  flush()

  // As in vim, a selected line break is drawn as one cell, so that a selected empty line shows.
  const breakSelected = selection?.mode === "line" ? selected !== undefined : isSelected(column)
  if (index >= text.length && breakSelected && cell >= left) {
    put(area, cell - left, 0, " ", { bg: theme.selection })
  }
}

/**
 * Draws an editor in the area, with the line numbers on the left: the number of the line of the
 * cursor, and for the others how far they are from it, which is the count that `j` and `k` take.
 * With the focus, it also places the cursor of the terminal and marks its line.
 */
export function drawEditor(area: Area, editor: EditorState, focused: boolean): void {
  const { frame, theme, rect } = area
  const { vim, scroll } = editor
  const { lines, cursor } = vim.buffer
  const gutter = gutterColumns(lines.length)
  const columns = rect.columns - gutter
  if (columns <= 0 || rect.rows <= 0) {
    return
  }
  const cursorText = lines[cursor.line] ?? ""
  const cell = cellAt(cursorText, cursor.column)
  const index = indexAt(cursorText, cursor.column)
  const width = index < cursorText.length ? clusterWidth(clusterAt(cursorText, index)) : 1
  const { top, left } = scrolledTo(
    scroll,
    { line: cursor.line, cell, width },
    { columns, rows: rect.rows },
    lines.length,
  )
  scroll.top = top
  scroll.left = left
  editor.rows = rect.rows

  for (let row = 0; row < rect.rows && top + row < lines.length; row++) {
    const line = top + row
    const y = rect.y + row
    const current = line === cursor.line
    const bg = current && focused ? theme.currentRow : theme.background
    if (current && focused) {
      paint(frame, { x: rect.x, y, columns: rect.columns, rows: 1 }, { bg })
    }
    const number = current
      ? String(line + 1).padEnd(gutter - 1)
      : String(Math.abs(line - cursor.line)).padStart(gutter - 1)
    const fg = !current ? theme.faint : focused ? theme.focus : theme.muted
    put(area, 0, row, number, { fg, bg, bold: current })
    const textRect = { x: rect.x + gutter, y, columns, rows: 1 }
    drawText({ frame, theme, rect: textRect }, editor, line, left, bg)
  }
  if (focused) {
    frame.cursor = {
      x: rect.x + gutter + cell - left,
      y: rect.y + cursor.line - top,
      shape: vim.mode === "insert" ? "bar" : "block",
    }
  }
}
