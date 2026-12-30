// The editing of a cell: a value, one the type refuses, NULL, the default, a long one, and undo.
import { openSample } from "../../../src/ui/demo.ts"
import { openUiTest } from "../../helpers/ui.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  "INSERT",
  '"x" is not a valid order_status.',
  "~ ◻  1064            19 →  refunded",
  "total has no default, and cannot be NULL.",
  "status cannot be NULL. Type a value.",
  "3 queued",
]

export async function run(): Promise<void> {
  const ui = openUiTest()
  await ui.settle()
  ui.app.run(() => openSample(ui.app))
  await ui.settle()
  const steps: readonly (readonly [text: string, keys: string])[] = [
    ["", "l l i"],
    ["", "ctrl+u"],
    ["x", "enter"],
    ["", "ctrl+u"],
    ["refunded", "tab"],
    ["", "ctrl+d enter"],
    ["", "escape h i ctrl+n enter"],
    ["", "ctrl+d enter"],
    ["", "u"],
    ["", "ctrl+r"],
    ["", "j j l l l i ctrl+u"],
    [`{"漢字": "${"0123456789".repeat(9)}"}`, "home right ctrl+right"],
    ["", "enter j j l i ctrl+n enter"],
    ["", "i backspace enter"],
    ["", "escape"],
  ]
  for (const [text, keys] of steps) {
    ui.terminal.type(text)
    ui.press(...keys.split(" "))
    await ui.settle()
    const { cursor } = ui.terminal.frame
    console.log(keys, ui.screen(), cursor?.x ?? -1, cursor?.y ?? -1)
    for (const change of ui.app.state.queue.changes) {
      console.log(JSON.stringify(change))
    }
  }
}
