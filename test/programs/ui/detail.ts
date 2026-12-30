// The whole value of a cell: laid out, scrolled, copied, resized, and far longer than the screen.
import type { ValueKind } from "../../../src/pg/types/index.ts"
import { focusPanel } from "../../../src/ui/actions.ts"
import { columnOf } from "../../../src/ui/grid/columns.ts"
import { Grid } from "../../../src/ui/grid/grid.ts"
import { SyntheticSource } from "../../../src/ui/grid/testing.ts"
import { openUiTest } from "../../helpers/ui.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  '"z": 1.50',
  "1-20, more below",
  "..Hello!",
  "copied true",
  "Copied the whole value",
  "This value is NULL.",
]

export async function run(): Promise<void> {
  const pairs = ' "k":"some words",'.repeat(60_000)
  const values: readonly (readonly [ValueKind, string | null])[] = [
    ["json", `{"a": {"b": [1, "漢 \\"", null], "c": []},${pairs} "z": 1.50}`],
    ["text", `Dear 漢字,\r\n\tan escape \u202e and ${"many words ".repeat(90_000)}`],
    ["bytea", `\\x${"00ff48656c6c6f21".repeat(60_000)}`],
    ["text", null],
  ]
  const ui = openUiTest()
  await ui.settle()
  const grid = new Grid({
    source: new SyntheticSource(1, values.length, (_, column) => values[column]?.[1] ?? null),
    columns: values.map(([kind]) => columnOf(kind, kind, { primary: false, foreign: false })),
    windowSize: 200,
    run: ui.app.run,
  })
  ui.update((state) => {
    state.grid = grid
    focusPanel(state, "results")
  })
  await ui.settle()
  for (const [, value] of values) {
    for (const keys of ["K", "2 ctrl+d", "k", "y", "G", "g g"]) {
      ui.press(...keys.split(" "))
      await ui.settle()
      console.log(keys, ui.screen(), JSON.stringify(ui.terminal.cell(4, 3)))
    }
    console.log("copied", ui.services.clipboard.text === value)
    ui.press("ctrl+f")
    ui.terminal.resize(60, 16)
    console.log(ui.screen())
    ui.terminal.resize(80, 24)
    ui.press("escape", "l")
  }
  console.log(ui.screen())
}
