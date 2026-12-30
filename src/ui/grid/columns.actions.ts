// The keys that change the columns of the grid: their width, and whether they are shown.
import { truncate, widthOf } from "tui"
import { notify } from "../actions.ts"
import { type Option, select } from "../components/dialog.ts"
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

/** The most columns of the screen that a name and a type take in the picker. */
const nameColumns = 30
const typeColumns = 26

/** Cuts texts to a width and pads them, so that what follows them is aligned. */
function aligned(texts: readonly string[], limit: number): string[] {
  const cut = texts.map((text) => truncate(text, limit))
  const widest = Math.max(0, ...cut.map((text) => widthOf(text)))
  return cut.map((text) => text + " ".repeat(widest - widthOf(text)))
}

/** Lists every column with its type, then goes to the one picked, which is shown if it was not. */
async function pickColumn(app: App, grid: Grid): Promise<void> {
  const { columns, hiddenCount } = grid
  const names = aligned(
    columns.map((column) => column.name),
    nameColumns,
  )
  const types = aligned(
    columns.map((column) => column.typeName),
    typeColumns,
  )
  const options = columns.map((_column, index): Option => {
    const note = grid.isHidden(index) ? "hidden" : ""
    const label = `${names[index] ?? ""}  ${types[index] ?? ""}  ${note}`.trimEnd()
    return { value: String(index), label }
  })
  const firstHidden = columns.findIndex((_column, index) => grid.isHidden(index))
  const picked = await select(app, {
    title: hiddenCount === 0 ? "Columns" : `Columns (${hiddenCount} hidden)`,
    message: "Pick a column to go to it. A hidden one is shown again.",
    options,
    value: String(firstHidden < 0 ? grid.column : firstHidden),
  })
  if (picked !== null) {
    grid.showColumn(Number(picked))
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
    onColumns(app, "pick-column", "list the columns, and show a hidden one", "zo", (grid) =>
      app.run(() => pickColumn(app, grid)),
    ),
  ]
}
