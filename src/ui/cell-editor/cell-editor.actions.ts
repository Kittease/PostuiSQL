// The key that edits a cell of the grid, and those that work while its value is typed.
import { inGrid } from "../grid/grid.actions.ts"
import type { Action, Hint } from "../keymap/keymap.ts"
import type { App } from "../panel.ts"
import { cellEditorComponent, editCell, queueCell, queueCellAndNext } from "./cell-editor.ts"

/** Before the moves of the grid: editing comes first in its hints. */
export const order = 39

/** The actions that edit a cell in its place. */
export function cellEditorActions({ state }: App): readonly Action[] {
  function inEditor(
    name: string,
    description: string,
    keys: readonly string[],
    hint: Hint,
    run: () => void,
  ): Action {
    return {
      id: `cell.${name}`,
      description,
      hint,
      bindings: keys.map((one) => ({
        context: `component:${cellEditorComponent}`,
        keys: one,
        modes: ["insert"],
      })),
      run,
    }
  }
  return [
    {
      id: "grid.edit",
      description: "edit the value of the cell",
      hint: { label: "edit" },
      bindings: [inGrid("i", ["normal"]), inGrid("enter", ["normal"])],
      edits: true,
      run: () => editCell(state),
    },
    inEditor("queue", "queue the value", ["enter"], { label: "queue" }, () => {
      queueCell(state)
    }),
    inEditor(
      "queue-next",
      "queue the value and edit the next cell",
      ["tab"],
      { label: "queue, next cell" },
      () => queueCellAndNext(state),
    ),
    inEditor("null", "put NULL in the cell", ["ctrl+n"], { label: "NULL" }, () =>
      state.cellEditor?.setSpecial("null"),
    ),
    inEditor("default", "put the default of the column", ["ctrl+d"], { label: "default" }, () =>
      state.cellEditor?.setSpecial("default"),
    ),
    inEditor(
      "cancel",
      "leave the value as it was",
      ["escape", "ctrl+c"],
      { label: "cancel", pinned: true },
      () => {
        state.cellEditor = null
      },
    ),
  ]
}
