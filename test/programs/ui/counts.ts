// A count typed before a sequence, inside it, or both.
import { openUiTest } from "../../helpers/ui.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  "1 0 ctrl+w > 36",
  "ctrl+w 1 0 < 26",
  "2 ctrl+w 5 > 36",
  "ctrl+w 9 9 9 9 9 9 9 9 9 9 9 < 26",
  "pending 2 ctrl+w 10",
  "ctrl+w 0 26",
  "g 1 profiles",
]

export async function run(): Promise<void> {
  const ui = openUiTest()
  await ui.settle()
  ui.press("g", "2")
  const show = (keys: string) => {
    ui.press(...keys.split(" "))
    console.log(keys, ui.terminal.find("╭─ 6 ")?.x)
  }
  show("1 0 ctrl+w >")
  show("ctrl+w 1 0 <")
  show("2 ctrl+w 5 >")
  show("ctrl+w 9 9 9 9 9 9 9 9 9 9 9 <")
  ui.press("2", "ctrl+w", "1", "0")
  console.log("pending", ui.app.keymap.pending())
  console.log(ui.screen())
  ui.press("escape")
  show("ctrl+w 0")
  ui.press("g", "1")
  console.log("g 1", ui.app.state.focus)
}
