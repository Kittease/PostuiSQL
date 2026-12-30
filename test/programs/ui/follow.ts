// Following foreign keys: to the row a cell references, to the rows that reference one, and back
// through the rows that others replaced.
import { createFakeServices } from "../../../src/core/fakes/index.ts"
import { openTable } from "../../../src/ui/open-table.ts"
import { openUiTest } from "../../helpers/ui.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  "SELECT * FROM public.customers\\nWHERE id = 11;",
  "orders · customer_id · 2 rows",
  "SELECT * FROM public.orders\\nWHERE customer_id = 11;",
  "ctrl+o 5 1",
  "2 g i 0 0",
  "id has no foreign key to follow.",
  "No table has a foreign key to order_items.",
  "There is no earlier buffer to go back to.",
]

export async function run(): Promise<void> {
  const ui = openUiTest({ services: createFakeServices() })
  await ui.settle()
  const { state } = ui.app
  const press = async (keys: string) => {
    ui.press(...keys.split(" "))
    await ui.settle()
    const { grid, editor, buffers, notifications } = state
    console.log(keys, grid?.row, grid?.column, JSON.stringify(editor.vim.buffer.text))
    const jumps = [...buffers.back, ...buffers.forward]
    console.log(jumps.map(({ buffer, rows }) => `${buffer} ${rows?.text ?? ""}`).join(" | "))
    console.log(notifications.map(({ message }) => message).join(" | "), ui.screen())
  }
  await press("enter")
  ui.update(() => openTable(ui.app, { schema: "public", name: "orders" }))
  await ui.settle()
  await press("5 j l")
  await press("g d")
  await press("g r")
  await press("enter")
  await press("ctrl+o")
  await press("ctrl+o")
  await press("ctrl+o")
  await press("2 g i")
  await press("g d")
  await press("X")
  await press("g r")
  await press("escape")
  ui.update(() => openTable(ui.app, { schema: "public", name: "order_items" }))
  await ui.settle()
  await press("g r")
  await press("l l g d")
  await press("g 1 x")
  ui.app.detach()
  await ui.app.idle()
}
