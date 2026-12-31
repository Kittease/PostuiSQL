// SQL and Results side by side: their places, the border between them, the focus, the want of room,
// and the file.
import { panelSizesPath } from "../../../src/ui/panel-sizes/panel-sizes.ts"
import { openUiTest } from "../../helpers/ui.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  "g 5 34,0 34,8 sql",
  "ctrl+w H 34,0 97,0 sql",
  "ctrl+w 1 0 > 34,0 107,0 sql",
  "1 0 ctrl+w - 34,0 97,0 sql",
  "ctrl+l 34,0 97,0 results",
  "ctrl+w H 97,0 34,0 results",
  "3 ctrl+w > 100,0 34,0 results",
  "ctrl+w s 100,0 0,0 results",
  "ctrl+w K 0,40 0,0 results",
  "ctrl+w H 100,0 0,0 results",
  "ctrl+w s 100,0 34,0 results",
  '{"sidebarColumns":null,"sqlRows":null,"sqlColumns":60,"main":"side-by-side","resultsFirst":true}',
  "Too narrow to put SQL beside Results. Ctrl+w s hides the sidebar.",
  "ctrl+w s 34,0 0,0 results",
  "a wrong value 26,0 26,8 profiles",
]

export async function run(): Promise<void> {
  const ui = openUiTest({ columns: 160, rows: 50 })
  await ui.settle()
  const path = panelSizesPath(ui.services)
  const show = (step: string, { app, terminal } = ui) => {
    const corners = ["╭─ 5 ", "╭─ 6 "].map((title) => terminal.find(title))
    const places = corners.map((at) => (at === null ? "none" : `${at.x},${at.y}`)).join(" ")
    console.log(step, places, app.state.focus)
  }
  for (const keys of [
    "g 5",
    "ctrl+w H",
    "ctrl+w 1 0 >",
    "1 0 ctrl+w -",
    "ctrl+l",
    "ctrl+w H",
    "3 ctrl+w >",
    "ctrl+w s",
    "ctrl+w K",
    "ctrl+w H",
    "ctrl+w s",
  ]) {
    ui.press(...keys.split(" "))
    show(keys)
  }
  console.log(ui.screen())
  ui.app.detach()
  await ui.app.idle()
  console.log((ui.services.files.contents.get(path) ?? "").trim())

  const next = openUiTest({ services: ui.services })
  await next.settle()
  console.log(next.app.state.notifications.map(({ message }) => message).join("\n"))
  next.press("ctrl+w", "s")
  show("ctrl+w s", next)
  console.log(next.screen())

  next.services.files.contents.set(path, '{"main":["side-by-side"],"sqlColumns":"9"}')
  const last = openUiTest({ services: next.services })
  await last.settle()
  show("a wrong value", last)
}
