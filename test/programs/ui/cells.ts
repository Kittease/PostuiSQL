// Every type of the seed in the grid, then values far longer than what is read of them.

import { focusPanel } from "../../../src/ui/actions.ts"
import { cellRenderer, fitCell } from "../../../src/ui/grid/cells.ts"
import { columnOf, maxColumnWidth } from "../../../src/ui/grid/columns.ts"
import { Grid } from "../../../src/ui/grid/grid.ts"
import { SyntheticSource } from "../../../src/ui/grid/testing.ts"
import { typeSampleKinds, typeSampleRows } from "../../fixtures/type-samples.ts"
import { openUiTest } from "../../helpers/ui.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = ["✗ false", "\\xdeadbeef 4 B"]

export async function run(): Promise<void> {
  const ui = openUiTest()
  await ui.settle()
  ui.update((state) => focusPanel(state, "results"))
  const samples = new Grid({
    source: new SyntheticSource(
      typeSampleRows.length,
      typeSampleKinds.length,
      (row, column) => typeSampleRows[row]?.[column] ?? null,
    ),
    columns: typeSampleKinds.map(([name, kind]) =>
      columnOf(name, kind, { primary: name === "id", foreign: name === "a_bigint" }),
    ),
    windowSize: 200,
    run: ui.app.run,
  })
  ui.update((state) => {
    state.grid = samples
  })
  ui.terminal.resize(160, 50)
  await ui.settle()
  for (const keys of ["0", "6 l", "6 l", "6 l", "$"]) {
    ui.press(...keys.split(" "))
    console.log(keys, ui.screen())
  }
  ui.terminal.resize(80, 24)
  const drawCell = cellRenderer("NULL")
  for (const [kind, piece] of [
    ["text", "a\n漢🎉"],
    ["json", '{"a b" :  "\\"" }, '],
    ["array", "e\u0301\u202e"],
    ["bytea", "\\x00"],
  ] as const) {
    const column = columnOf("a", kind, { primary: false, foreign: true })
    const cell = drawCell(piece.repeat(200_000), column, ui.app.state.theme)
    console.log(JSON.stringify([cell, fitCell(cell, maxColumnWidth), fitCell(cell, 3)]))
  }
}
