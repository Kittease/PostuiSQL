// The Chart tab: a snippet that opens on its chart, the form, what it refuses, what it writes.
import { createFakeServices } from "../../../src/core/fakes/index.ts"
import { focusPanel, openObject, showTab } from "../../../src/ui/actions.ts"
import { openSnippet } from "../../../src/ui/open-snippet.ts"
import { openUiTest } from "../../helpers/ui.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  "bar · 12 rows",
  "month does not hold numbers.",
  "line · 12 rows",
  "-- @chart line x=month y=revenue,orders",
  "This query has no chart.",
  "Line 1: pie is not a chart type.",
]

export async function run(): Promise<void> {
  const services = createFakeServices()
  const { snippets } = services.config
  const ui = openUiTest({ services })
  await ui.settle()
  ui.press("enter")
  await ui.settle()
  const sample = snippets.items.at(0)
  if (sample === undefined) {
    throw new Error("There is no sample snippet.")
  }
  ui.app.run(() => openSnippet(ui.app, sample))
  await ui.settle()
  console.log(ui.screen())
  ui.press("c", "l", "l", "l", "tab", "tab")
  ui.terminal.type(",month")
  ui.press("enter")
  await ui.settle()
  console.log(ui.screen())
  ui.press("ctrl+w")
  ui.press("ctrl+u")
  ui.terminal.type("revenue, orders")
  ui.press("enter")
  await ui.settle()
  console.log(ui.screen(), snippets.items.at(0)?.text)
  for (const sql of ["select 1", "-- @chart pie\nselect 1"]) {
    ui.update((state) => {
      openObject(state, { kind: "query", title: "scratch" }, sql)
      showTab(state, "chart")
      focusPanel(state, "results")
    })
    console.log(ui.screen())
  }
}
