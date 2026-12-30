// The suggestions of the SQL editor: without a connection, then with the names of a database.
import { openUiTest } from "../../helpers/ui.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  "K SELECT  keyword",
  "T order_items",
  "C product_id",
  "SELECT * from order_items o where o.quantity",
  "Nothing to suggest here.",
]

export async function run(): Promise<void> {
  const ui = openUiTest()
  await ui.settle()
  const show = async (text: string, ...keys: string[]) => {
    ui.terminal.type(text)
    await ui.settle()
    ui.press(...keys)
    await ui.settle()
    console.log(ui.screen(), JSON.stringify(ui.terminal.frame.cursor))
  }
  ui.press("g", "5", "i")
  await show("sel")
  await show("", "escape")
  await show("", "escape", "u", "g", "1", "enter")
  ui.press("g", "5", "i")
  await show("sel", "tab")
  await show(" * from ", "ctrl+n")
  await show("", "tab")
  await show(" o where o.")
  await show("qua", "enter")
  await show("\nand o.id", "ctrl+n", "backspace")
  await show("", "ctrl+space", "ctrl+p")
  await show("", "escape")
  await show(" -- a", "ctrl+space")
  console.log(ui.app.state.editor.vim.buffer.text)
}
