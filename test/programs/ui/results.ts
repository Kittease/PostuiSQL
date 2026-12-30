// The Results tab: the rows of a table and their count, an error above them, a command, and the
// statement run again.
import { createFakeServices } from "../../../src/core/fakes/index.ts"
import { focusPanel } from "../../../src/ui/actions.ts"
import { countDelayMs } from "../../../src/ui/grid/rows.ts"
import { openTable } from "../../../src/ui/open-table.ts"
import { openUiTest } from "../../helpers/ui.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  "row 1 of ~48000000 · id bigint",
  "row 1 of 5000 · id bigint",
  "row 5000 of 5000",
  'relation "nope" does not exist',
  "INSERT 0 1 · 0 ms",
  "Run again on shop-local?",
]

export async function run(): Promise<void> {
  const services = createFakeServices()
  services.shop.respond("insert into orders default values", { command: "INSERT 0 1" })
  const ui = openUiTest({ services })
  await ui.settle()
  ui.press("enter")
  await ui.settle()
  const press = async (keys: string) => {
    ui.press(...keys.split(" "))
    await ui.settle()
    console.log(keys, ui.screen())
  }
  const type = async (sql: string) => {
    ui.update((state) => {
      state.editor.vim.replaceText(sql)
      focusPanel(state, "sql")
    })
    await press("g g enter")
    ui.update((state) => focusPanel(state, "results"))
  }
  ui.app.run(() => openTable(ui.app, { schema: "audit", name: "events" }))
  await ui.settle()
  console.log(ui.screen())
  ui.advance(countDelayMs)
  await ui.settle()
  console.log(ui.screen())
  await press("G")
  await press("l z c")
  await press("R")
  await type("select * from nope")
  await press("escape")
  await type("insert into orders default values")
  await press("R")
  await press("y")
  console.log(JSON.stringify(ui.app.state.sources), ui.app.state.run.results.length)
  ui.app.detach()
  await ui.app.idle()
  console.log(services.connections.current?.statements.join(" | "))
}
