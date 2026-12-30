// The keys of the grid that follow the foreign keys of a row.
import { inGrid } from "../grid/grid.actions.ts"
import type { Action } from "../keymap/keymap.ts"
import type { App } from "../panel.ts"
import { followForeignKey, listReferencing } from "./follow.ts"

/** After the keys that filter. */
export const order = 49

/** Going to the row that a cell references, or to the rows that reference this one. */
export function followActions(app: App): readonly Action[] {
  const { state } = app
  return [
    {
      id: "grid.follow",
      description: "go to the row that this value references",
      hint: {
        label: "follow",
        when: () => state.grid?.columns[state.grid.column]?.reference === true,
      },
      bindings: [inGrid("gd", ["normal"])],
      run: () => followForeignKey(app),
    },
    {
      id: "grid.referencing",
      description: "list the rows that reference this one",
      bindings: [inGrid("gr", ["normal"])],
      run: () => listReferencing(app),
    },
  ]
}
