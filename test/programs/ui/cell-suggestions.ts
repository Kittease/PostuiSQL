// The suggestions in a cell: the labels of an enum, the rows of a foreign key, and the words.
import { openSample } from "../../../src/ui/demo.ts"
import { openUiTest } from "../../helpers/ui.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  "│ DEFAULT    'pending'::order_status │",
  "Tab accept · Ctrl+n Ctrl+p choose",
  "Searching customers…",
  "│ 13  Ada Ritchie ",
  "│ now()  when it is applied │",
  "1 queued",
]

export async function run(): Promise<void> {
  const ui = openUiTest()
  await ui.settle()
  ui.app.run(() => openSample(ui.app))
  await ui.settle()
  const show = () => {
    const { cursor } = ui.terminal.frame
    console.log(ui.screen(), cursor?.x ?? -1, cursor?.y ?? -1)
  }
  const steps: readonly (readonly [text: string, keys: string])[] = [
    ["", "l l i"],
    ["", "ctrl+n ctrl+p"],
    ["", "ctrl+u"],
    ["sh", "tab"],
    ["", "enter h i ctrl+u"],
    ["ri", "left"],
    ["", "ctrl+n"],
    ["", "enter"],
    ["", "5 l i ctrl+u"],
    ["n", "ctrl+n escape"],
    ["", "backspace"],
    ["", "ctrl+n enter"],
  ]
  for (const [text, keys] of steps) {
    ui.terminal.type(text)
    ui.press(...keys.split(" "))
    show()
    // Twice the time without a key after which the rows are read.
    ui.advance(300)
    show()
    await ui.settle()
    show()
  }
  for (const change of ui.app.state.queue.changes) {
    console.log(JSON.stringify(change))
  }
}
