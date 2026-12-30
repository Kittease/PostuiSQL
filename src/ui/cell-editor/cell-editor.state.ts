import type { CellEditor } from "./cell-editor.ts"

/** The cell being edited in the grid, or null. While there is one, it takes every key. */
export type CellEditorState = CellEditor | null

/** Nothing is edited when the app starts. */
export function createCellEditorState(): CellEditorState {
  return null
}
