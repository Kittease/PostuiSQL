// The key that copies what is under the cursor of the grid, or what is selected.

import { inGrid } from "../grid/grid.actions.ts"
import type { Action } from "../keymap/keymap.ts"
import type { App } from "../panel.ts"
import { pressCopy } from "./copy.ts"

/** After the keys of the columns. */
export const order = 47

/**
 * The action that copies. `y` and `yy` cannot be two actions, since the first keys would hide the
 * others: the same one is told apart by how soon it comes again.
 */
export function copyActions(app: App): readonly Action[] {
  return [
    {
      id: "grid.copy",
      description: "copy the value or selection, twice the row",
      bindings: [inGrid("y", ["normal", "visual"])],
      run: ({ count, counted }) => pressCopy(app, count, counted),
    },
  ]
}
