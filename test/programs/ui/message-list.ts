// A message that does not fit in the status line, and the list of the last ones.
import { notify } from "../../../src/ui/actions.ts"
import { openUiTest } from "../../helpers/ui.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  "Commit it to",
  ":messages shows the rest",
  "There has been no message yet",
  "─ Messages ─",
  "of 68",
]

export async function run(): Promise<void> {
  const ui = openUiTest()
  await ui.settle()
  ui.press("g", "<")
  console.log(ui.screen())
  ui.press("escape")
  ui.update((state) => {
    notify(
      state,
      "top-customers.sql is saved in the repository. Commit it to share it with others.",
    )
    notify(state, "too long 漢字 ".repeat(60).trim(), "error")
    notify(state, "One line.\nAnother \u001b one.", "warning")
  })
  for (const [columns, rows] of [
    [80, 24],
    [160, 50],
    [60, 16],
  ] as const) {
    ui.terminal.resize(columns, rows)
    console.log(ui.screen())
  }
  ui.terminal.resize(80, 24)
  ui.press("escape")
  console.log(ui.screen())
  ui.update((state) => {
    for (let index = 0; index < 50; index++) {
      notify(state, `Message ${index}.`, index % 2 === 0 ? "success" : "info")
    }
  })
  ui.press(":")
  ui.terminal.type("messages")
  ui.press("enter")
  for (const keys of ["k", "ctrl+u", "g g", "ctrl+f", "G", "q"]) {
    ui.press(...keys.split(" "))
    console.log(keys, ui.screen(), JSON.stringify(ui.terminal.cell(15, 4)))
  }
}
