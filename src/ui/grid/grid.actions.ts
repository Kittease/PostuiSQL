// The keys that move the cursor of the grid and select its rows.
import { notify } from "../actions.ts"
import type { Action, Binding, Invocation, Mode } from "../keymap/keymap.ts"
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
    bindings: keys.map((one) => inGrid(one, ["normal", "visual"])),
    run: (invocation) => {
      const { grid } = app.state
      if (grid !== null) {
        run(grid, invocation)
      }
    },
  }
}

/** The binding of some keys in some modes: it is visual while a range is being selected. */
export function inGrid(keys: string, modes: readonly Mode[]): Binding {
  return { context: `component:${gridComponent}`, keys, modes }
}

/** The selection of rows in the Results tab. */
function selectionActions(app: App): readonly Action[] {
  const { state } = app
  const explain = (refusal: string | null) => {
    if (refusal !== null) {
      notify(state, refusal, "warning")
    }
  }
  return [
    {
      id: "grid.select",
      description: "select the row, or the range of rows",
      hint: { label: "select" },
      bindings: [inGrid("space", ["normal", "visual"])],
      run: ({ count }) => explain(state.grid?.toggleSelected(count) ?? null),
    },
    {
      id: "grid.select-range",
      description: "start to select a range of rows",
      bindings: [inGrid("V", ["normal"])],
      run: () => explain(state.grid?.startRange() ?? null),
    },
    {
      id: "grid.leave-range",
      description: "forget the range of rows",
      hint: { label: "cancel" },
      bindings: [inGrid("escape", ["visual"]), inGrid("V", ["visual"])],
      run: () => state.grid?.leaveRange(),
    },
    {
      id: "grid.select-all",
      description: "select every loaded row, or none",
      bindings: [inGrid("ctrl+a", ["normal", "visual"])],
      run: () => state.grid?.toggleAll(),
    },
  ]
}

/** The moves of the cursor and the selection in the rows of the Results tab. */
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
      on.counted ? grid.goToRow(on.count - 1) : grid.goToFirstRow(),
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
    ...selectionActions(app),
  ]
}
