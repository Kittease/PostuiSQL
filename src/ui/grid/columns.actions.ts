// The keys that change the columns of the grid: their width, and whether they are shown.
import { notify } from "../actions.ts"
import type { Action } from "../keymap/keymap.ts"
import type { App } from "../panel.ts"
import { gridComponent } from "./grid.actions.ts"
import type { Grid } from "./grid.ts"

/** After the moves of the grid. */
export const order = 45

function onColumns(
  { state }: App,
  name: string,
  description: string,
  keys: string,
  run: (grid: Grid, count: number) => void,
): Action {
  return {
    id: `grid.${name}`,
    description,
    bindings: [{ context: `component:${gridComponent}`, keys }],
    run: ({ count }) => {
      if (state.grid !== null) {
        run(state.grid, count)
      }
    },
  }
}

function hideColumns({ state }: App, grid: Grid, count: number): void {
  if (!grid.hideColumns(count)) {
    notify(state, "This is the only column shown. Show another one before you hide it.", "warning")
  }
}

/** The actions on the columns of the Results tab. */
export function columnsActions(app: App): readonly Action[] {
  return [
    onColumns(app, "narrow-column", "make the column narrower", "<", (grid, count) =>
      grid.resizeColumn(-count),
    ),
    onColumns(app, "widen-column", "make the column wider", ">", (grid, count) =>
      grid.resizeColumn(count),
    ),
    onColumns(app, "reset-widths", "reset the widths of the columns", "z=", (grid) =>
      grid.resetWidths(),
    ),
    onColumns(app, "hide-column", "hide the column", "zc", (grid, count) =>
      hideColumns(app, grid, count),
    ),
  ]
}
