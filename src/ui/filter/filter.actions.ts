// The keys of the grid that filter and sort its rows.
import { inGrid } from "../grid/grid.actions.ts"
import type { Action } from "../keymap/keymap.ts"
import type { App } from "../panel.ts"
import { clearAll, cycleSort, filterByValue } from "./filter.ts"

/** After the key that copies. */
export const order = 48

/** The actions that change the filters and the sort of the rows, through their SQL. */
export function filterActions(app: App): readonly Action[] {
  return [
    {
      id: "grid.filter",
      description: "keep the rows that have this value",
      hint: { label: "filter" },
      bindings: [inGrid("f", ["normal"])],
      run: () => filterByValue(app),
    },
    {
      id: "grid.sort",
      description: "sort by the column: up, down, not at all",
      bindings: [inGrid("s", ["normal"])],
      run: () => cycleSort(app),
    },
    {
      id: "grid.clear-filters",
      description: "clear the filters and the sort",
      bindings: [inGrid("X", ["normal"])],
      run: () => clearAll(app),
    },
  ]
}
