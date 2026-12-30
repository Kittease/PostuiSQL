// Creating a report, then adding, editing, moving and removing its blocks.
import { computedField, createFakeServices } from "../../../src/core/fakes/index.ts"
import { openUiTest } from "../../helpers/ui.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  "6 Report · made",
  "This type of chart needs a column for X.",
  "Parameters of made",
  "This block is alone in its row",
  "The report was not saved: its file has",
  '"params":[{"name":"least","value":"7"}],"blocks":[]',
]

export async function run(): Promise<void> {
  const services = createFakeServices()
  const answer = { fields: [computedField("n", 20)], rows: [["7"]] }
  services.shop.respond("select 1 as n\nfrom orders", answer)
  services.shop.respond("select 2 as n where 2 < $1", answer)
  const ui = openUiTest({ columns: 100, rows: 30, services })
  const { reports } = services.config
  await ui.settle()
  const show = async (...keys: string[]) => {
    for (const key of keys) {
      ui.press(key)
      await ui.settle()
    }
    console.log(keys.join(" "), ui.screen())
    console.log(JSON.stringify(reports.items.at(-1)))
  }
  const type = (text: string) => ui.terminal.type(text)
  await show("enter", "g", "4", "R")
  type("made")
  await show("enter")
  // The snippet with a chart.
  await show("a", "j", "enter")
  await show("enter")
  await show("a", "enter")
  type("select 1 as n")
  ui.press("enter")
  type("from orders")
  await show("tab", "tab", "l", "enter")
  await show("shift+tab", "h", "h", "tab", "tab")
  type('n, "a, b"')
  await show("enter")
  await show("a", "enter")
  type("select 2 as n where 2 < :least")
  await show("tab", "enter")
  type("7")
  await show("enter")
  await show("K", ">", ">", "H")
  await show("2", "K")
  await show("J", ">")
  await show("e", "tab")
  type("Least")
  await show("enter")
  const [first] = reports.items
  reports.items = first === undefined ? [] : [first]
  await show("L")
  reports.items = []
  ui.press("escape", "escape")
  await show("g", "4", "R")
  type("made")
  await show("enter", "a", "enter")
  type("select 2 as n where 2 < :least")
  await show("tab", "enter")
  type("7")
  await show("enter")
  const [made] = reports.items
  if (made !== undefined) {
    const { scope, name, title, refreshSeconds, params, blocks } = made
    const copies = [...blocks, ...blocks]
    reports.items = [{ scope, name, title, refreshSeconds, params, blocks: copies }]
    await show("e", "tab", "tab", "enter")
    await show("escape")
    reports.items = [made]
  }
  await show("d", "d", "y")
  console.log(services.connections.current?.statements.join(" | "))
}
