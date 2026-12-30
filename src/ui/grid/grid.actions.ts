// The keys that move the cursor of the grid.
import type { Action, Binding, Invocation } from "../keymap/keymap.ts"
import type { App } from "../panel.ts"
import type { Grid } from "./grid.ts"

export const order = 40

/** The name of the grid in the contexts of the keymap. */
export const gridComponent = "grid"

function move(
  app: App,
  name: string,
  description: string,
  keys: readonly string[],
  run: (grid: Grid, invocation: Invocation) => void,
): Action {
  return {
    id: `grid.${name}`,
    description,
    bindings: keys.map((one): Binding => ({ context: `component:${gridComponent}`, keys: one })),
    run: (invocation) => {
      const { grid } = app.state
      if (grid !== null) {
        run(grid, invocation)
      }
    },
  }
}

/** The moves of the cursor in the rows of the Results tab. */
export function gridActions(app: App): readonly Action[] {
  return [
    move(app, "left", "go to the column on the left", ["h", "left"], (grid, { count }) =>
      grid.moveColumns(-count),
    ),
    move(app, "down", "go down a row", ["j", "down"], (grid, { count }) => grid.moveRows(count)),
    move(app, "up", "go up a row", ["k", "up"], (grid, { count }) => grid.moveRows(-count)),
    move(app, "right", "go to the column on the right", ["l", "right"], (grid, { count }) =>
      grid.moveColumns(count),
    ),
    move(app, "first-column", "go to the first column", ["0", "home"], (grid) =>
      grid.goToColumn(0),
    ),
    move(app, "last-column", "go to the last column", ["$", "end"], (grid) =>
      grid.goToColumn(grid.columns.length - 1),
    ),
    move(app, "first-row", "go to the first row, or to that of the count", ["gg"], (grid, on) =>
      grid.goToRow(on.count - 1),
    ),
    move(app, "last-row", "go to the last row, or to that of the count", ["G"], (grid, on) =>
      on.counted ? grid.goToRow(on.count - 1) : grid.goToLastRow(),
    ),
    move(app, "half-page-down", "go down half a page", ["ctrl+d"], (grid, { count }) =>
      grid.scrollPages(count / 2),
    ),
    move(app, "half-page-up", "go up half a page", ["ctrl+u"], (grid, { count }) =>
      grid.scrollPages(-count / 2),
    ),
    move(app, "page-down", "go down a page", ["ctrl+f", "pagedown"], (grid, { count }) =>
      grid.scrollPages(count),
    ),
    move(app, "page-up", "go up a page", ["ctrl+b", "pageup"], (grid, { count }) =>
      grid.scrollPages(-count),
    ),
  ]
}
