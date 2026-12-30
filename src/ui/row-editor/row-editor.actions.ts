// The keys that add rows to the table of the grid, and delete some.
import { inGrid } from "../grid/grid.actions.ts"
import type { Action } from "../keymap/keymap.ts"
import type { App } from "../panel.ts"
import { deleteRows, insertRows, pasteRows } from "./row-editor.ts"

/** After the key that edits a cell, and before the moves of the grid. */
export const order = 39

/** The actions that queue new rows and deletions. */
export function rowEditorActions(app: App): readonly Action[] {
  return [
    {
      id: "grid.new-row",
      description: "add a row above the cursor",
      hint: { label: "new" },
      bindings: [inGrid("o", ["normal"])],
      edits: true,
      run: ({ count }) => insertRows(app, count),
    },
    {
      id: "grid.delete-row",
      description: "delete the row, or the selected ones",
      hint: { label: "delete" },
      bindings: [inGrid("dd", ["normal", "visual"])],
      edits: true,
      run: ({ count }) => deleteRows(app, count),
    },
    {
      id: "grid.paste-rows",
      description: "paste the copied rows as new ones",
      bindings: [inGrid("p", ["normal"])],
      edits: true,
      run: ({ count }) => pasteRows(app, count),
    },
  ]
}
