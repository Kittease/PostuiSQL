// The filters and the sort of the rows: the keys of the grid, `:where`, the line that shows them,
// and what the SQL panel becomes.
import { focusPanel, openObject } from "../../../src/ui/actions.ts"
import { openTable } from "../../../src/ui/open-table.ts"
import { openUiTest } from "../../helpers/ui.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  "WHERE status = 'paid'",
  "ORDER BY total DESC;",
  "status = 'paid'   total ▼",
  "(select id, total from orders limit 5) AS q",
  "This is not a complete condition.",
  "There is no filter and no sort to clear.",
]

export async function run(): Promise<void> {
  const ui = openUiTest()
  await ui.settle()
  const press = async (keys: string) => {
    ui.press(...keys.split(" "))
    await ui.settle()
    const { filter, editor, notifications } = ui.app.state
    console.log(keys, ui.screen())
    console.log(filter.chips.join(" | "), JSON.stringify(editor.vim.buffer.text))
    console.log(notifications.map(({ message }) => message).join(" | "))
  }
  const where = async (condition: string) => {
    ui.press(":")
    ui.terminal.type(`where ${condition}`)
    await press("enter")
  }
  await press("enter")
  ui.app.run(() => openTable(ui.app, { schema: "public", name: "orders" }))
  await ui.settle()
  await press("l l f")
  await press("l s")
  await press("s")
  await where("id > 1010 or total < 100")
  await where("total and")
  await press("s")
  await press("X")
  await press("X")
  ui.update((state) => {
    openObject(state, { kind: "query", title: "scratch" }, "select id, total from orders limit 5")
    focusPanel(state, "sql")
  })
  await press("enter")
  ui.update((state) => focusPanel(state, "results"))
  await press("l s")
  await press("f")
  ui.update((state) => focusPanel(state, "sql"))
  await press("u u")
  ui.app.detach()
  await ui.app.idle()
}
