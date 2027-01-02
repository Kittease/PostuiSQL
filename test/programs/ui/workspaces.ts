// Two connections: what one runs while the other is on the screen, the keys that are dropped between
// them, what they share, and closing one. scriptc can copy an object that is passed as another type:
// a state that is changed behind, then drawn, shows that it did not.
import { focusPanel, openObject, setTheme } from "../../../src/ui/actions.ts"
import type { App } from "../../../src/ui/panel.ts"
import { hidePanel } from "../../../src/ui/panel-sizes/arrangement.ts"
import { openTwoConnections, update } from "../../helpers/two-connections.ts"
import type { UiTest } from "../../helpers/ui.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  "shop-local shown null, shop-prod behind running",
  "shop-prod: UPDATE 3 in 0 ms",
  "behind: UPDATE 3",
  "queued: 0 0",
  "queued: 0 1",
  "theme: light light, focus: results",
  "closed: false,true",
  "closed: true,true",
]

function show(ui: UiTest, app: App): void {
  app.workspaces.show(app.id)
  ui.terminal.settle()
}

export async function run(): Promise<void> {
  const { ui, first, second } = await openTwoConnections(100, 30)
  const { opened } = ui.services.connections
  const queued = () =>
    console.log(`queued: ${first.state.queue.changes.length} ${second.state.queue.changes.length}`)
  console.log(ui.screen())

  openObject(second.state, { kind: "query", title: "scratch" }, update)
  focusPanel(second.state, "sql")
  second.redraw()
  ui.terminal.settle()
  opened[1]?.pause()
  ui.press("enter")
  await new Promise<void>((resolve) => setImmediate(resolve))
  show(ui, first)
  console.log(
    first.state.connections.items
      .map(({ name, isShown, mark }) => `${name} ${isShown ? "shown" : "behind"} ${mark}`)
      .join(", "),
  )
  opened[1]?.resume()
  await ui.settle()
  console.log(ui.screen())
  console.log(`behind: ${second.state.run.results.map(({ command }) => command).join()}`)
  show(ui, second)
  console.log(ui.screen())

  ui.press("ctrl+o")
  await ui.settle()
  focusPanel(second.state, "results")
  for (const app of [first, second, first, second]) {
    show(ui, app)
    ui.press("d")
  }
  queued()
  ui.press("d")
  queued()

  focusPanel(first.state, "changes")
  setTheme(second.state, "light")
  hidePanel(second.state, "changes")
  show(ui, first)
  const { theme: shownTheme } = first.state.settings.ui
  const { theme: leftTheme } = second.state.settings.ui
  console.log(`theme: ${shownTheme} ${leftTheme}, focus: ${first.state.focus}`)
  console.log(ui.screen())

  first.workspaces.close(second.id)
  await ui.settle()
  console.log(`closed: ${opened.map(({ closed }) => closed).join()}`)
  console.log(ui.screen())
  ui.app.detach()
  await ui.app.idle()
  console.log(`closed: ${opened.map(({ closed }) => closed).join()}`)
}
