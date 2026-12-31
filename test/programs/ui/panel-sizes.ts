// The sizes of the panels: the keys that change them, their limits, the zoom, and their file.
import { panelSizesPath } from "../../../src/ui/panel-sizes/panel-sizes.ts"
import { openUiTest } from "../../helpers/ui.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  "5 ctrl+w + 31x8",
  "g 5 31x8",
  "3 ctrl+w + 31x11",
  "9 9 ctrl+w + 31x15",
  "ctrl+w > 30x15",
  "zoomed",
  '{"sidebarColumns":30,"sqlRows":15}',
  "again 30x15",
  "ctrl+w = 26x8",
]

export async function run(): Promise<void> {
  const ui = openUiTest()
  await ui.settle()
  const show = (step: string, { terminal } = ui) => {
    const results = terminal.find("╭─ 6 ")
    console.log(step, results === null ? "zoomed" : `${results.x}x${results.y}`)
  }
  for (const keys of ["5 ctrl+w +", "g 5", "3 ctrl+w +", "9 9 ctrl+w +", "ctrl+w >", "+", "+"]) {
    ui.press(...keys.split(" "))
    show(keys)
  }
  console.log(ui.screen())
  ui.app.detach()
  await ui.app.idle()
  console.log(ui.services.files.contents.get(panelSizesPath(ui.services)))

  const next = openUiTest({ services: ui.services })
  await next.settle()
  show("again", next)
  next.press("ctrl+w", "=")
  show("ctrl+w =", next)
}
