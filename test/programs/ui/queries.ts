// The Queries panel: opening a snippet, saving it under both scopes, following its file, renaming it
// and deleting it.
import { parseSnippet } from "../../../src/config/snippets.ts"
import { createFakeServices } from "../../../src/core/fakes/index.ts"
import { followDelayMs } from "../../../src/ui/queries/files.ts"
import { openUiTest } from "../../helpers/ui.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  "◇ pending-orders",
  "pending-orders.sql is saved.",
  "Another program changed this file",
  "pending-orders.sql changed on the disk",
  "sales/new.sql is saved in the repository",
  "+yours",
  "pending-orders is now sales/pending.",
  "sales-dashboard still uses pending-orders",
  "Copied the SQL of sales/pending.",
  "The file queries/sales/pending.sql",
  "The snippet sales/pending is deleted.",
]

export async function run(): Promise<void> {
  const services = createFakeServices()
  const { snippets } = services.config
  const ui = openUiTest({ columns: 120, rows: 40, services })
  await ui.settle()
  const show = async (...keys: string[]) => {
    for (const key of keys) {
      ui.press(key)
      await ui.settle()
    }
    console.log(keys.join(" "), ui.screen())
    console.log(ui.app.state.notifications.map(({ message }) => message).join("\n"))
    ui.app.state.notifications = []
  }
  const command = async (line: string) => {
    ui.press(":")
    ui.terminal.type(line)
    await show("enter")
  }
  const write = (text: string) => {
    snippets.items = snippets.items.map((item) =>
      item.name === "pending-orders"
        ? parseSnippet({ scope: "repo", name: "pending-orders" }, text)
        : item,
    )
  }

  await show("g", "4", "g", "g", "enter")
  await show("d", "d")
  await command("w")
  write("\ufeffselect 1;\r\nselect 2;\r\n")
  ui.advance(followDelayMs)
  // Nothing here reads a disk: the files are read before the next turn of the event loop.
  await new Promise<void>((resolve) => setImmediate(resolve))
  await show("x")
  write("select 3;")
  await command("w")
  await show("k", "enter")

  await command("new")
  await command("saveas sales/new")
  await show("enter")
  await command("new")
  await command("saveas sales/new")
  await show("j", "enter")
  await show("y")
  await show("g", "4", "g", "g", "j", "j", "r", "ctrl+u")
  ui.terminal.type("sales/pending")
  await show("enter")
  await show("y")
  console.log("clipboard", JSON.stringify(services.clipboard.text))
  await show("d", "d")
  await show("y")
  await show("n")
  ui.terminal.type("costs")
  await show("enter")
  for (const { scope, name, text } of snippets.items) {
    console.log(scope, name, JSON.stringify(text))
  }
}
