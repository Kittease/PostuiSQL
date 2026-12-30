// The command line: a completion, an edit inside a long line, the history, and mistakes.
import { openUiTest } from "../../helpers/ui.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [":theme <name>", ":nope is not a command."]

export async function run(): Promise<void> {
  const ui = openUiTest()
  await ui.settle()
  for (const keys of [
    ": t",
    "tab",
    "space l i g h t left",
    "enter",
    ": n o p e enter",
    "escape",
    ": up up",
    "down down",
    "tab tab shift+tab",
    "escape",
    ": h e l p enter",
    "escape",
    ": t h e m e space d a r k enter",
  ]) {
    ui.press(...keys.split(" "))
    console.log(keys, ui.screen(), JSON.stringify(ui.terminal.frame.cursor))
  }
  ui.press(":")
  ui.terminal.input("\x1b[200~where note = '漢字'\r\n  AND id > 3\x1b[201~")
  ui.terminal.type(" OR total > 10".repeat(6))
  ui.press("left", "left")
  console.log(ui.screen(), JSON.stringify(ui.terminal.frame.cursor))
  ui.press("ctrl+c")
}
