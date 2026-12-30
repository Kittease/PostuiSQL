// The columns of the grid: resized, hidden, and shown again from their list.
import { Grid } from "../../../src/ui/grid/grid.ts"
import { plainColumns, SyntheticSource } from "../../../src/ui/grid/testing.ts"
import { openUiTest } from "../../helpers/ui.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  "2 hidden columns",
  "Columns (2 hidden)",
  "1 hidden column ",
  "This is the only column shown",
]

export async function run(): Promise<void> {
  const ui = openUiTest()
  await ui.settle()
  const source = new SyntheticSource(1_000_000, 60)
  const columns = plainColumns(source)
  const grid = new Grid({ source, columns, windowSize: 200, run: ui.app.run })
  ui.update((state) => {
    state.grid = grid
    state.focus = "results"
  })
  for (const keys of [
    "9 >",
    "l",
    "2 <",
    "2 z c",
    "G",
    "0",
    "z o",
    "enter",
    "z =",
    "9 9 z c",
    "z c",
    "z o",
    "escape",
  ]) {
    ui.press(...keys.split(" "))
    await ui.settle()
    console.log(keys, ui.screen(), grid.column, grid.hiddenCount)
  }
  // The next grid of the buffer, with fewer columns.
  const { choices } = grid
  const next = new SyntheticSource(50, 3)
  const again = new Grid({
    source: next,
    columns: plainColumns(next),
    windowSize: 200,
    run: ui.app.run,
    choices,
  })
  ui.update((state) => {
    state.grid = again
  })
  await ui.settle()
  console.log(ui.screen(), again.hiddenCount)
}
