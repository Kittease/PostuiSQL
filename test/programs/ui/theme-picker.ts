// The theme picker: previews with the keys and the mouse, a theme given up and one that is kept.
import { withThemeColor } from "../../../src/core/index.ts"
import { changeSettings } from "../../../src/ui/actions.ts"
import { openUiTest } from "../../helpers/ui.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  "› ● onedark_deep",
  "Your [theme] colours stay on top.",
  'Write theme = "onedark_light" under [ui]',
]

export async function run(): Promise<void> {
  const ui = openUiTest()
  await ui.settle()
  const show = (step: string) => {
    const { settings, theme } = ui.app.state
    const place = ui.terminal.find("Abc") ?? { x: 0, y: 0 }
    const cells = [0, 4, 6].map((at) => ui.terminal.cell(place.x + at, place.y))
    console.log(step, ui.screen(), settings.ui.theme, JSON.stringify([theme, cells]))
  }
  for (const keys of [": t h e m e enter", "j", "G", "escape", ": t h e m e enter", "2 j"]) {
    ui.press(...keys.split(" "))
    show(keys)
  }
  const { x, y } = ui.terminal.find("onedark_light") ?? { x: 0, y: 0 }
  ui.terminal.wheel(x, y, "down")
  show("wheel")
  ui.update((state) => {
    changeSettings(state, withThemeColor(state.settings, "border", "red", ":set"))
  })
  show("own colour")
  const row = ui.terminal.find("onedark_light") ?? { x: 0, y: 0 }
  ui.terminal.click(row.x, row.y)
  show("click")
  ui.press("enter")
  show("enter")
}
