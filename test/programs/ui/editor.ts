// The SQL editor: colours, wide characters, a paste, a selection, a search, undo, a long line,
// replaced characters, pairs and scrolling.
import { openUiTest } from "../../helpers/ui.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = ["-- note", "SELECT sum(x)", "f('a')", ":::ECT"]

export async function run(): Promise<void> {
  const ui = openUiTest()
  await ui.settle()
  ui.press("g", "5", "i")
  ui.terminal.input(
    "\x1b[200~SELECT sum(x), 'é漢' -- note\r\nFROM t /* a\r\nb */ WHERE a > :b\x1b[201~",
  )
  console.log(ui.screen(), JSON.stringify(ui.terminal.frame.cursor))
  for (const keys of [
    "escape",
    "2 k",
    "V",
    "escape",
    "/ s u m enter",
    "u",
    "ctrl+r",
    "y y",
    "9 9 p",
    "A x",
    "escape",
    "0",
  ]) {
    ui.press(...keys.split(" "))
    const cells = [30, 34, 41, 45].map((x) => ui.terminal.cell(x, 1))
    console.log(keys, ui.screen(), JSON.stringify([cells, ui.terminal.frame.cursor]))
  }
  for (const keys of [
    "g g",
    "3 r :",
    "v l l r - u",
    "r enter",
    "9 ctrl+x ctrl+e",
    "2 ctrl+y",
    "O f ( ' a ' )",
    "[ backspace ( escape",
    "u",
    "ctrl+r",
  ]) {
    ui.press(...keys.split(" "))
    console.log(keys, ui.screen(), JSON.stringify(ui.terminal.frame.cursor))
  }
}
