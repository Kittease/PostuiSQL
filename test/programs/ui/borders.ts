// The borders of three layouts moved with the keys, those that cannot move, and their file.
import { writePanelLayout } from "../../../src/core/index.ts"
import { chosenLayout } from "../../../src/ui/panel-sizes/arrangement.ts"
import { panelSizesPath } from "../../../src/ui/panel-sizes/panel-sizes.ts"
import { openUiTest } from "../../helpers/ui.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  "1 0 ctrl+w > (1:5/2/3:8/4:12):26 | 5:18/6",
  "ctrl+w 1 0 > (2:14/5):90 | 6",
  "9 9 ctrl+w + (2:14/5):26 | 6",
  "4 ctrl+w + 6/((1/2/3/4):38 | 5)",
  "ctrl+w > 6/((1/2/3/4):38 | 5):41",
  "No panel is on the left or the right of this one, so its width cannot change.",
  'file {"layout":"6/((1/2/3/4):38 | 5):41"}',
  'read {"sidebarColumns":40,"sqlRows":12} (1/2/3/4):40 | 5:12/6',
  'read {"layout":"5 | 7"} 1/2/3/4 | 5/6',
  "read { 1/2/3/4 | 5/6",
]

export async function run(): Promise<void> {
  for (const [line, steps] of [
    ["1/2/3/4 | 5/6", ["g 2", "2 ctrl+w +", "g 5", "ctrl+w 1 0 +", "1 0 ctrl+w >"]],
    ["2/5 | 6", ["g 5", "1 0 ctrl+w +", "ctrl+w 1 0 >", "g 6", "9 9 ctrl+w +"]],
    ["6/(1/2/3/4 | 5)", ["g 3", "4 ctrl+w +", "g 6", "ctrl+w 9 9 -", "ctrl+w >"]],
  ] as const) {
    const ui = openUiTest({ columns: 160, rows: 50 })
    const path = panelSizesPath(ui.services)
    ui.services.files.contents.set(path, JSON.stringify({ layout: line }))
    await ui.settle()
    for (const keys of steps) {
      ui.press(...keys.split(" "))
      console.log(keys, writePanelLayout(chosenLayout(ui.app.state)))
    }
    for (const { message } of ui.app.state.notifications) {
      console.log(message)
    }
    console.log(ui.screen())
    ui.app.detach()
    await ui.app.idle()
    console.log("file", (ui.services.files.contents.get(path) ?? "").trim())
  }

  for (const text of ['{"sidebarColumns":40,"sqlRows":12}', '{"layout":"5 | 7"}', "{"]) {
    const ui = openUiTest()
    ui.services.files.contents.set(panelSizesPath(ui.services), text)
    await ui.settle()
    console.log("read", text, writePanelLayout(chosenLayout(ui.app.state)))
  }
}
