// The schema panel: the tree of a connection, its search, the system schemas, and opening a table.
import { createFakeServices } from "../../../src/core/fakes/index.ts"
import { openUiTest } from "../../helpers/ui.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  "No tables yet",
  "Could not be read",
  "t customers",
  "▸ pg_catalog",
  "SELECT * FROM audit.events;",
]

export async function run(): Promise<void> {
  const services = createFakeServices()
  services.catalog.failNext(new Error("The server is starting up"))
  const ui = openUiTest({ services })
  await ui.settle()
  ui.press("g", "2")
  console.log(ui.screen())
  ui.press("g", "1", "enter")
  await ui.settle()
  ui.press("g", "2")
  console.log(ui.screen())
  for (const keys of ["R", "j", ".", "G", ".", "/ v e n t", "enter", "enter"]) {
    ui.press(...keys.split(" "))
    await ui.settle()
    console.log(keys, ui.screen())
  }
  console.log(ui.app.state.editor.vim.buffer.text)
}
