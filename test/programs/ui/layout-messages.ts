// The messages about the layout, which leave as soon as the screen makes them untrue.
import { createFakeServices } from "../../../src/core/fakes/index.ts"
import { panelSizesPath } from "../../../src/ui/panel-sizes/panel-sizes.ts"
import { openUiTest, type UiTest } from "../../helpers/ui.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  "g 6 = ",
  "ctrl+w c = Panel 6 is hidden. g6 shows it again.",
  "g 5 = Panel 6 is hidden. g6 shows it again.",
  "g 6 = ",
  "+ = ",
  "ctrl+w x = A zoomed panel has all the room. Leave the zoom to move it.",
  "+ = ",
  "ctrl+w > = No panel is on the left or the right of this one, so its width cannot change.",
  "ctrl+w H = ",
  "80 columns = No room for every panel: g1 to g6 show the others.",
  "160 columns = ",
]

function show(step: string, { app }: UiTest): void {
  console.log(`${step} = ${app.state.notifications.map(({ message }) => message).join(" / ")}`)
}

export async function run(): Promise<void> {
  const services = createFakeServices()
  services.files.contents.set(panelSizesPath(services), '{"layout":"6/(1/2/3/4 | 5)"}')
  const ui = openUiTest({ columns: 160, rows: 50, services })
  await ui.settle()
  for (const keys of ["g 6", "ctrl+w c", "g 5", "g 6", "+", "ctrl+w x", "+", "ctrl+w >"]) {
    ui.press(...keys.split(" "))
    show(keys, ui)
  }
  ui.press("ctrl+w", "H")
  show("ctrl+w H", ui)
  ui.press("ctrl+w", "2", "L")
  for (const columns of [80, 160]) {
    ui.terminal.resize(columns, 50)
    await ui.settle()
    show(`${columns} columns`, ui)
  }
  console.log(ui.screen())
}
