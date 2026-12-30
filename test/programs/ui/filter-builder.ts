// The filter builder: its list, its questions, and what the SQL panel becomes.
import { openTable } from "../../../src/ui/open-table.ts"
import { openUiTest } from "../../helpers/ui.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  "No condition: every row is shown.",
  "This cannot be empty.",
  "is not a valid numeric",
  "where status IN ('paid', 'shipped')",
  "WHERE status IN ('paid', 'shipped')\\n  AND total >= 100",
  "This is not a complete condition.",
  "AND (id < 1050 or id = 1060)",
  "The conditions did not change.",
]

export async function run(): Promise<void> {
  const ui = openUiTest()
  await ui.settle()
  const press = async (keys: string) => {
    for (const key of keys.split(" ")) {
      ui.press(key)
      await ui.settle()
    }
    const { editor, notifications } = ui.app.state
    console.log(keys, ui.screen())
    console.log(JSON.stringify(editor.vim.buffer.text))
    console.log(notifications.map(({ message }) => message).join(" | "))
  }
  const type = async (text: string, keys: string) => {
    ui.terminal.type(text)
    await press(keys)
  }
  await press("enter")
  ui.app.run(() => openTable(ui.app, { schema: "public", name: "orders" }))
  await ui.settle()
  await press("F")
  await press("a /")
  await type("status", "enter enter")
  // IN is the seventh operator of an enum.
  await press("6 l tab")
  await type("paid, shipped", "enter")
  await press("a /")
  await type("total", "enter enter")
  await press("5 l enter")
  await type("a lot", "enter")
  await press("ctrl+u")
  await type("100", "enter")
  await press("enter")
  ui.press(":")
  await type("where id < 1050 or id = 1061", "enter")
  await press("F G e")
  await press("ctrl+u")
  await type("id < 1050 or", "enter")
  await type(" id = 1060", "enter")
  await press("enter")
  await press("F g g c")
  await press("escape")
  await press("e enter")
  await press("enter")
  await press("F 9 d d")
  await press("enter")
  ui.app.detach()
  await ui.app.idle()
}
