// The Relations tab: moving between the tables, the depth, another centre, and opening a table.
import { openSample } from "../../../src/ui/demo.ts"
import { openUiTest } from "../../helpers/ui.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  "public.orders · depth 2",
  "┏━ order_items ━",
  "public.order_items · depth 2",
  "1 table hidden",
  "There is no table further away.",
  "SELECT * FROM public.products;",
  "row 1 of 8",
]

export async function run(): Promise<void> {
  const ui = openUiTest()
  await ui.settle()
  ui.app.run(() => openSample(ui.app))
  await ui.settle()
  ui.press("[")
  console.log(ui.screen())
  ui.terminal.resize(160, 50)
  for (const keys of ["] d", "9 ] d", "l", "enter", "h", "j", "[ d", "g d"]) {
    ui.press(...keys.split(" "))
    await ui.settle()
    console.log(keys, ui.screen())
  }
  console.log(ui.app.state.editor.vim.buffer.text)
}
