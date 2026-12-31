// The panels moved with every key, their places on the screen, a report, the refusals, and the file.
import { writePanelLayout } from "../../../src/core/index.ts"
import { chosenLayout } from "../../../src/ui/panel-sizes/arrangement.ts"
import { panelSizesPath } from "../../../src/ui/panel-sizes/panel-sizes.ts"
import { openUiTest, type UiTest } from "../../helpers/ui.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  "g 5: (1/2:9/3/4):40 | 5:12/6 at 0,0 0,5 0,14 0,31 40,0 40,12 sql",
  "ctrl+w x: (1/2:9/3/4):40 | 6/5:12 at 0,0 0,5 0,14 0,31 40,36 40,0 sql",
  "ctrl+w L: (1/2:9/3/4):40 | 6 | 5 at 0,0 0,5 0,14 0,31 100,0 40,0 sql",
  "1 0 ctrl+w >: (1/2:9/3/4):40 | 6 | 5:70 at 0,0 0,5 0,14 0,31 90,0 40,0 sql",
  "ctrl+w H: 5:70 | (1/2:9/3/4):40 | 6 at 70,0 70,5 70,14 70,31 0,0 110,0 sql",
  "ctrl+w r: 6 | 5:70 | (1/2:9/3/4):40 at 120,0 120,5 120,14 120,31 50,0 0,0 sql",
  "2 ctrl+w R: (1/2:9/3/4):40 | 6 | 5:70 at 0,0 0,5 0,14 0,31 90,0 40,0 sql",
  "ctrl+w 2 J: (1/2/5/3/4):40 | 6 at 0,0 0,5 0,33 0,40 0,19 40,0 sql",
  "2 ctrl+w H: (1/(5 | 2)/3/4):40 | 6 at 0,0 26,5 0,26 0,36 0,5 52,0 sql",
  "ctrl+w 6 x: (1/(6 | 2)/3/4):40 | 5 at 0,0 34,5 0,28 0,38 60,0 0,5 sql",
  "ctrl+w K: 5/1/(6 | 2)/3/4 at 0,8 126,13 0,32 0,40 0,0 0,13 sql",
  "ctrl+w J: 1/(6 | 2)/3/4/5 at 0,0 126,5 0,24 0,32 0,40 0,5 sql",
  "ctrl+w 5 J: 1/(6 | 2)/3/4/5 at 0,0 126,5 0,24 0,32 0,40 0,5 sql",
  "  Panel 5 is this one. Type the number of another panel.",
  "ctrl+w 9 x: 1/(6 | 2)/3/4/5 at 0,0 126,5 0,24 0,32 0,40 0,5 sql",
  "  There is no panel 9. Each panel has its number, 1 to 6, in its border.",
  "g 3: 1/(6 | 2)/3/4/5 at 0,0 126,5 0,24 0,32 0,40 0,5 changes",
  "ctrl+w c: 1/(6 | 2)/-3/4/5 at 0,0 126,5 none 0,29 0,40 0,5 sql",
  "  Panel 3 is hidden. g3 shows it again.",
  "g 2: 1/(6 | 2)/-3/4/5 at 0,0 126,5 none 0,29 0,40 0,5 schema",
  "ctrl+w 3 L: 1/(6 | 2)/-3/4/5 at 0,0 126,5 none 0,29 0,40 0,5 schema",
  "  Panel 3 is hidden. g3 shows it again.",
  "ctrl+w x: 1/(2 | 6)/-3/4/5 at 0,0 0,5 none 0,29 0,40 34,5 schema",
  "+: 1/(2 | 6)/-3/4/5 at none 0,0 none none none none schema",
  "ctrl+w r: 1/(2 | 6)/-3/4/5 at none 0,0 none none none none schema",
  "  A zoomed panel has all the room. Leave the zoom to move it.",
  "+: 1/(2 | 6)/-3/4/5 at 0,0 0,5 none 0,29 0,40 34,5 schema",
  "report: 1/(2 | 6)/-3/4/5 at 0,0 0,5 none 0,34 none 34,5 results",
  "  Not connected. The report runs once you connect to a profile.",
  "ctrl+w K: 6/1/2/-3/4/5 at 0,18 0,23 none 0,40 none 0,0 results",
  "ctrl+w 5 x: 6/1/2/-3/4/5 at 0,18 0,23 none 0,40 none 0,0 results",
  "  The report hides panel 5. Close it to move a panel there.",
  "ctrl+w x: 1/6/2/-3/4/5 at 0,0 0,23 none 0,40 none 0,5 results",
  '{"layout":"1/6/2/-3/4/5"}',
  "80x24: 1/2/3/4 | 5 | 6 at 0,0 0,13 0,16 0,19 none 26,0 results",
  "  No room for every panel: g1 to g6 show the others.",
  "ctrl+w x: 1/2/3/4 | 6 | 5 at none none none none 40,0 0,0 results",
  "ctrl+w R: 6 at none none none none none 0,0 results",
  "  This is the only panel shown, so it cannot move. Show another one to move it.",
]

const titles = ["1 Profiles", "2 Schema", "3 Changes", "4 Queries", "5 ", "6 "] as const

function show(step: string, { app, terminal }: UiTest): void {
  const corners = titles.map((title) => terminal.find(`╭─ ${title}`))
  const places = corners.map((at) => (at === null ? "none" : `${at.x},${at.y}`)).join(" ")
  console.log(`${step}: ${writePanelLayout(chosenLayout(app.state))} at ${places}`, app.state.focus)
  for (const { message } of app.state.notifications) {
    console.log(" ", message)
  }
  app.state.notifications = []
}

export async function run(): Promise<void> {
  const ui = openUiTest({ columns: 160, rows: 50 })
  const path = panelSizesPath(ui.services)
  ui.services.files.contents.set(path, '{"layout":"(1/2:9/3/4):40 | 5:12/6"}')
  await ui.settle()
  for (const keys of [
    "g 5",
    "ctrl+w x",
    "ctrl+w L",
    "1 0 ctrl+w >",
    "ctrl+w H",
    "ctrl+w r",
    "2 ctrl+w R",
    "ctrl+w 2 J",
    "2 ctrl+w H",
    "ctrl+w 6 x",
    "ctrl+w K",
    "ctrl+w J",
    "ctrl+w 5 J",
    "ctrl+w 9 x",
    "g 3",
    "ctrl+w c",
    "g 2",
    "ctrl+w 3 L",
    "ctrl+w x",
    "+",
    "ctrl+w r",
    "+",
  ]) {
    ui.press(...keys.split(" "))
    show(keys, ui)
  }
  console.log(ui.screen())
  ui.press(":")
  ui.terminal.type("report sales-dashboard")
  ui.press("enter")
  await ui.settle()
  show("report", ui)
  for (const keys of ["ctrl+w K", "ctrl+w 5 x", "ctrl+w x"]) {
    ui.press(...keys.split(" "))
    show(keys, ui)
  }
  console.log(ui.screen())
  ui.app.detach()
  await ui.app.idle()
  console.log((ui.services.files.contents.get(path) ?? "").trim())

  const small = openUiTest()
  small.services.files.contents.set(path, '{"layout":"1/2/3/4 | 5 | 6"}')
  await small.settle()
  small.press("g", "6")
  show("80x24", small)
  small.press("ctrl+w", "x")
  show("ctrl+w x", small)

  const alone = openUiTest()
  alone.services.files.contents.set(path, '{"layout":"6"}')
  await alone.settle()
  alone.press("ctrl+w", "R")
  show("ctrl+w R", alone)
}
