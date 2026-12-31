// The search in the help: words, keys, a command, wide characters, nothing found, and leaving it.
import { openUiTest } from "../../helpers/ui.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  "delete the row",
  "No key or command matches.",
  "Enter keep",
  "Esc show all",
  "closed true",
]

export async function run(): Promise<void> {
  const ui = openUiTest()
  await ui.settle()
  const show = (step: string) => {
    console.log(step, ui.screen(), JSON.stringify(ui.terminal.frame.cursor))
  }
  ui.press("?", "3", "j", "/")
  show("open")
  for (const text of [
    "row del",
    "Ctrl+D",
    "gd",
    ":theme",
    "grid.delete-row",
    "layout",
    "漢字 é🎉",
  ]) {
    ui.terminal.type(text)
    show(text)
    const at = ui.terminal.find("delete")
    console.log(JSON.stringify(ui.terminal.cell(at?.x ?? 0, at?.y ?? 0)))
    ui.press("ctrl+u")
  }
  ui.terminal.type("list")
  ui.press("down", "pagedown", "up")
  show("scrolled")
  ui.press("enter", "G")
  show("kept")
  ui.press("escape")
  show("whole")
  ui.press("escape")
  console.log("closed", ui.app.state.help === null)
}
