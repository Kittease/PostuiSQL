// An action that edits, on a profile that can write and on a read-only one.
import type { ActionSet } from "../../../src/ui/panel.ts"
import { openUiTest } from "../../helpers/ui.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  "deleted 2",
  "This profile is read-only. Connect",
  "This profile is read-only: cannot execute DELETE",
]

export async function run(): Promise<void> {
  const actions: ActionSet = () => [
    {
      id: "sample.delete",
      description: "delete the row",
      hint: { label: "delete row", panel: "queries", pinned: true },
      bindings: [{ context: "panel:queries", keys: "x x" }],
      edits: true,
      run: ({ count }) => console.log(`deleted ${count}`),
    },
  ]
  const ui = openUiTest({ columns: 160, rows: 50, actions })
  await ui.settle()
  for (const place of ["g g", "G"]) {
    ui.press("g", "1", ...place.split(" "), "enter")
    await ui.settle()
    ui.press("g", "4", "2", "x", "x")
    console.log(ui.screen())
  }
  ui.press("escape")
  ui.app.run(async () => {
    await ui.app.state.session.connection?.query("DELETE FROM orders")
  })
  await ui.settle()
  console.log(ui.screen())
}
