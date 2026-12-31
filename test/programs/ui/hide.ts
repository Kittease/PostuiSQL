// Panels hidden and shown again one by one, the lists that Ctrl+w s remembers, a report over them,
// and the file.
import { writePanelLayout } from "../../../src/core/index.ts"
import { chosenLayout } from "../../../src/ui/panel-sizes/arrangement.ts"
import { panelSizesPath } from "../../../src/ui/panel-sizes/panel-sizes.ts"
import { openUiTest, type UiTest } from "../../helpers/ui.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  "g 5 2:9/5 | 6/3 sql",
  "ctrl+w c 2:9/-5 | 6/3 results",
  "  Panel 5 is hidden. g5 shows it again.",
  "ctrl+w s -2:9/-5 | 6/-3 results",
  "ctrl+w c -2:9/-5 | 6/-3 results",
  "  This is the only panel shown, so it stays. Show another one to hide it.",
  "g 2 2:9/-5 | 6/-3 schema",
  "+ 2:9/-5 | 6/-3 schema",
  "ctrl+w c 2:9/-5 | 6/-3 schema",
  "  A zoomed panel has all the room. Leave the zoom to hide it.",
  "+ 2:9/-5 | 6/-3 schema",
  "report 2:9/-5 | 6/-3 results",
  "  Not connected. The report runs once you connect to a profile.",
  "ctrl+w c 2:9/-5 | -6/-3 schema",
  "ctrl+w s 2:9/-5 | -6/-3 schema",
  "  Only the sidebar is shown. Show SQL with g5 or Results with g6 to hide it.",
  "g 5 2:9/-5 | 6/-3 results",
  'file {"layout":"2:9/-5 | 6/-3","sidebar":[3]}',
  '{"layout":"5 | 6","sidebar":[2,9,"1"]} -1/2/-3/-4 | 5 | 6 results',
  '{"layout":"5 | 6","sidebar":2} 1/2/3/4 | 5 | 6 results',
]

function show(step: string, { app }: UiTest): void {
  const { focus, notifications } = app.state
  console.log(step, writePanelLayout(chosenLayout(app.state)), focus)
  for (const { message } of notifications) {
    console.log(" ", message)
  }
  app.state.notifications = []
}

export async function run(): Promise<void> {
  const ui = openUiTest({ columns: 160, rows: 50 })
  const path = panelSizesPath(ui.services)
  ui.services.files.contents.set(path, '{"layout":"2:9/5 | 6/3"}')
  await ui.settle()
  for (const keys of ["g 5", "ctrl+w c", "ctrl+w s", "ctrl+w c", "g 2", "+", "ctrl+w c", "+"]) {
    ui.press(...keys.split(" "))
    show(keys, ui)
  }
  console.log(ui.screen())
  ui.press(":")
  ui.terminal.type("report sales-dashboard")
  ui.press("enter")
  await ui.settle()
  show("report", ui)
  for (const keys of ["ctrl+w c", "ctrl+w s", "g 5"]) {
    ui.press(...keys.split(" "))
    show(keys, ui)
  }
  console.log(ui.screen())
  ui.app.detach()
  await ui.app.idle()
  console.log("file", (ui.services.files.contents.get(path) ?? "").trim())

  for (const text of ['{"layout":"5 | 6","sidebar":[2,9,"1"]}', '{"layout":"5 | 6","sidebar":2}']) {
    const next = openUiTest({ columns: 160, rows: 50 })
    next.services.files.contents.set(path, text)
    await next.settle()
    next.press("ctrl+w", "s")
    show(text, next)
  }
}
