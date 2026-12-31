// The panels that leave a screen without room for all, those that come back, and the borders of those
// that stay.
import { writePanelLayout } from "../../../src/core/index.ts"
import { chosenLayout } from "../../../src/ui/panel-sizes/arrangement.ts"
import { panelSizesPath } from "../../../src/ui/panel-sizes/panel-sizes.ts"
import { openUiTest } from "../../helpers/ui.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  "80x24 1/2/3/4 | 5 | 6 12346 profiles",
  "No room for every panel: g1 to g6 show the others.",
  "80x24 g 5 12345 sql",
  "80x24 tab 56 results",
  "80x24 ctrl+w s 12345 sql",
  "60x16 g 3 136 changes",
  "120x30 g 3 123456 changes",
  "160x50 5 ctrl+w > 12345 sql",
  "1:34 | 2:34 | 3:34 | 4:27 | 5 | 6",
]

const titles = ["1 Profiles", "2 Schema", "3 Changes", "4 Queries", "5 ", "6 "] as const

export async function run(): Promise<void> {
  for (const [line, columns, rows] of [
    ["1/2/3/4 | 5 | 6", 80, 24],
    ["1/2/3/4/5/6", 60, 16],
    ["2/(5 | 6) | 1/3/4", 120, 30],
    ["1 | 2 | 3 | 4 | 5 | 6", 160, 50],
  ] as const) {
    const ui = openUiTest({ columns, rows })
    ui.services.files.contents.set(panelSizesPath(ui.services), JSON.stringify({ layout: line }))
    await ui.settle()
    const show = (step: string) => {
      const shown = titles.filter((title) => ui.terminal.find(`╭─ ${title}`) !== null)
      const numbers = shown.map((title) => title.slice(0, 1)).join("")
      console.log(`${columns}x${rows}`, step, numbers, ui.app.state.focus)
    }
    show(line)
    console.log(ui.app.state.notifications.map(({ message }) => message).join("\n"))
    for (const keys of ["g 5", "tab", "ctrl+h", "g 3", "ctrl+w s", "ctrl+w s", "5 ctrl+w >"]) {
      ui.press(...keys.split(" "))
      show(keys)
    }
    console.log(writePanelLayout(chosenLayout(ui.app.state)))
    console.log(ui.screen())
  }
}
