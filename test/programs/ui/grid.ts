// The grid: real rows, then a million of them, read and counted while the cursor moves.
import { openSample } from "../../../src/ui/demo.ts"
import { Grid } from "../../../src/ui/grid/grid.ts"
import { plainColumns, SyntheticSource } from "../../../src/ui/grid/testing.ts"
import { openUiTest } from "../../helpers/ui.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = ["row 1000000 of 1000000", "The rows could not be read"]

export async function run(): Promise<void> {
  const ui = openUiTest()
  await ui.settle()
  ui.app.run(() => openSample(ui.app))
  await ui.settle()
  console.log(ui.screen())
  const source = new SyntheticSource(1_000_000, 60)
  const columns = plainColumns(source)
  const grid = new Grid({ source, columns, windowSize: 200, run: ui.app.run })
  ui.update((state) => {
    state.grid = grid
  })
  for (const keys of [
    "j",
    "2 ctrl+d",
    "2 0 l",
    "G",
    "$",
    "ctrl+b",
    "5 0 0 g g",
    "0",
    "9 9 9 9 9 9 9 j",
  ]) {
    ui.press(...keys.split(" "))
    console.log(keys, ui.screen())
    await ui.settle()
    console.log(ui.screen())
  }
  source.failNext(new Error("The rows could not be read."))
  ui.press("4", "0", "0", "0", "G")
  await ui.settle()
  console.log(ui.screen(), JSON.stringify([source.offsets, source.cancelled, source.counts]))
  grid.close()
  await ui.settle()
  console.log(source.closed)
}
