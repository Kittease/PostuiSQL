// The sidebar hidden and shown again: the columns of the panels, the focus, the zoom, and the file.
import { panelSizesPath } from "../../../src/ui/panel-sizes/panel-sizes.ts"
import { openUiTest } from "../../helpers/ui.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  "3 ctrl+w > 29 profiles",
  "ctrl+w s 0 results",
  "tab 0 sql",
  "ctrl+h 0 sql",
  "ctrl+w > 0 sql",
  "The sidebar is hidden, so no width can change. Ctrl+w s shows it again.",
  "+ zoomed sql",
  "+ 0 sql",
  '{"layout":"(-1/-2/-3/-4):29 | 5/6","sidebar":[1,2,3,4]}',
  "again 0 results",
  "g 2 29 schema",
  '{"layout":"(-1/2/-3/-4):29 | 5/6","sidebar":[1,3,4]}',
  "a wrong value 26 profiles",
]

export async function run(): Promise<void> {
  const ui = openUiTest()
  await ui.settle()
  const path = panelSizesPath(ui.services)
  const show = (step: string, { app, terminal } = ui) => {
    const results = terminal.find("╭─ 6 ")
    console.log(step, results === null ? "zoomed" : results.x, app.state.focus)
  }
  for (const keys of ["3 ctrl+w >", "ctrl+w s", "tab", "ctrl+h", "ctrl+w >"]) {
    ui.press(...keys.split(" "))
    show(keys)
  }
  console.log(ui.app.state.notifications.map(({ message }) => message).join("\n"))
  console.log(ui.screen())
  for (const key of ["+", "+"]) {
    ui.press(key)
    show(key)
  }
  ui.app.detach()
  await ui.app.idle()
  console.log((ui.services.files.contents.get(path) ?? "").trim())

  const next = openUiTest({ services: ui.services })
  await next.settle()
  show("again", next)
  console.log(next.screen())
  next.press("g", "2")
  show("g 2", next)
  next.app.detach()
  await next.app.idle()
  console.log((next.services.files.contents.get(path) ?? "").trim())

  next.services.files.contents.set(path, '{"layout":["5/6"]}')
  const last = openUiTest({ services: next.services })
  await last.settle()
  show("a wrong value", last)
}
