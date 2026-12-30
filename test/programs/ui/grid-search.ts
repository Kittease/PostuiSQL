// The search in the rows in memory: with two windows apart, by turns, and in every type of the seed.
import { focusPanel } from "../../../src/ui/actions.ts"
import { columnOf } from "../../../src/ui/grid/columns.ts"
import { Grid } from "../../../src/ui/grid/grid.ts"
import { plainColumns, SyntheticSource } from "../../../src/ui/grid/testing.ts"
import { typeSampleKinds, typeSampleRows } from "../../fixtures/type-samples.ts"
import { openUiTest } from "../../helpers/ui.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  "match 1 of 4400 in 400 loaded rows",
  "No loaded row matches",
  "searching…",
  "· a_boolean",
]

export async function run(): Promise<void> {
  const ui = openUiTest()
  await ui.settle()
  const { run: runEffect } = ui.app
  const source = new SyntheticSource(1_000_000, 60)
  const columns = plainColumns(source)
  const apart = new Grid({ source, columns, windowSize: 200, run: runEffect })
  ui.update((state) => {
    state.grid = apart
    focusPanel(state, "results")
  })
  await ui.settle()
  for (const keys of [
    "G",
    "g g /",
    "c 5 enter",
    "n",
    "3 N",
    "k",
    "/ C",
    "enter",
    "/ r 3 c 7",
    "escape",
    "/ r 1 enter escape",
  ]) {
    ui.press(...keys.split(" "))
    await ui.settle()
    const at = ui.terminal.find("r0c5")
    console.log(keys, ui.screen(), JSON.stringify(ui.terminal.cell(at?.x ?? 0, at?.y ?? 0)))
  }

  const wide = new SyntheticSource(10_000, 60)
  const wideColumns = plainColumns(wide)
  const byTurns = new Grid({
    source: wide,
    columns: wideColumns,
    windowSize: 10_000,
    run: runEffect,
  })
  ui.update((state) => {
    state.grid = byTurns
  })
  await ui.settle()
  for (const keys of ["/ r 9", "9 9 9 c 5 9", "enter"]) {
    ui.press(...keys.split(" "))
    console.log(keys, ui.screen())
    await ui.settle()
    console.log(ui.screen())
  }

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
    run: runEffect,
  })
  ui.update((state) => {
    state.grid = samples
  })
  ui.terminal.resize(160, 50)
  await ui.settle()
  for (const keys of ["/ t r u e enter", "/ + 0 enter", "escape"]) {
    ui.press(...keys.split(" "))
    console.log(keys, ui.screen())
  }
}
