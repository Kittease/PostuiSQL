// The selection of rows: some of them, a range, rows that are not loaded, a refusal, and all.
import { focusPanel } from "../../../src/ui/actions.ts"
import { Grid } from "../../../src/ui/grid/grid.ts"
import { plainColumns, SyntheticSource } from "../../../src/ui/grid/testing.ts"
import { openUiTest } from "../../helpers/ui.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  "VISUAL",
  "506 selected",
  "Too many rows: select at most 10,000.",
]

export async function run(): Promise<void> {
  const ui = openUiTest()
  for (const key of [[], [0]]) {
    const source = new SyntheticSource(1_000_000, 3)
    const columns = plainColumns(source)
    const grid = new Grid({ source, columns, windowSize: 200, run: ui.app.run, key })
    ui.update((state) => {
      state.grid = grid
      focusPanel(state, "results")
    })
    await ui.settle()
    for (const keys of [
      "2 space",
      "j V 2 j",
      "space",
      "V j escape",
      "2 0 0 0 G V 5 0 0 j space",
      "g g V 2 0 0 0 0 j space",
      "escape",
      "ctrl+a",
    ]) {
      ui.press(...keys.split(" "))
      await ui.settle()
      const selected = grid.selectedCount > 10_000 ? [] : await grid.selectedRows()
      const values = selected.map(({ index, row }) => `${index} ${row[0]}`)
      console.log(keys, ui.screen(), grid.selectedCount, values.length, values.slice(0, 9).join())
    }
    ui.press("escape", "escape")
    console.log(ui.screen(), grid.selectedCount)
    grid.close()
  }
}
