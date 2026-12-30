// What the mouse does on the editor.
import type { PanelMouse, PointedCell } from "../panel.ts"
import type { EditorState } from "./editor.ts"
import { columnAtCell } from "./graphemes.ts"
import { gutterColumns } from "./view.ts"

/**
 * Puts the cursor on the character of a cell. Below the text it goes to the last line, and past the
 * end of a line to its end. As in vim, it drops the keys typed so far and the selection.
 */
function clickEditor({ vim, scroll }: EditorState, { column, row }: PointedCell): void {
  vim.reset()
  vim.leaveVisual()
  const { lines } = vim.buffer
  const line = Math.min(scroll.top + row, lines.length - 1)
  const cell = scroll.left + Math.max(0, column - gutterColumns(lines.length))
  vim.goTo({ line, column: columnAtCell(lines[line] ?? "", cell) })
}

/** Moves the lines in view, not past the ends. The cursor only moves to stay in view. */
function scrollEditor({ vim, scroll }: EditorState, distance: number, rows: number): void {
  const { lines, cursor } = vim.buffer
  const lowest = Math.max(0, lines.length - rows)
  const top = Math.max(0, Math.min(scroll.top + distance, lowest))
  scroll.top = top
  const line = Math.max(top, Math.min(cursor.line, top + Math.max(1, rows) - 1))
  if (line !== cursor.line) {
    vim.goTo({ line, column: cursor.column })
  }
}

/** A click places the cursor and the wheel scrolls. The editor stays in insert mode. */
export const editorMouse: PanelMouse = {
  click: ({ state }, at) => {
    clickEditor(state.editor, at)
    state.mode = state.editor.vim.mode
    return null
  },
  scroll: ({ state }, distance, rows) => scrollEditor(state.editor, distance, rows),
}
