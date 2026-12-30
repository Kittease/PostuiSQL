// Rows added, pasted and deleted in the grid: their marks, their places, undo, and refusals.
import { openSample } from "../../../src/ui/demo.ts"
import { openUiTest } from "../../helpers/ui.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  "+   DEFAULT  DEFAULT         DEFAULT    DEFAULT",
  "─ new row · customer_id bigint",
  "+ ! new row needs total, …",
  "3 queued",
  "- ◻    1062",
  "This row is new: it can be copied once it is applied.",
  "This row is already queued for deletion.",
  "Only rows copied from public.orders",
  "v_monthly_revenue is a view.",
]

export async function run(): Promise<void> {
  const ui = openUiTest({ columns: 100, rows: 40 })
  await ui.settle()
  ui.app.run(() => openSample(ui.app))
  await ui.settle()
  const steps: readonly (readonly [text: string, keys: string])[] = [
    ["", "j o"],
    ["", "l i"],
    ["7", "enter"],
    ["", "y"],
    ["", "g 3"],
    ["", "g 6 j j 2 d d"],
    ["", "k k k"],
    ["", "d d d d"],
    ["", "y y p"],
    ["", "3 u"],
    ["", "2 ctrl+r"],
    ["", "g g V 3 j d d"],
    ["", "R"],
    ["", "G y y 2 p"],
    ["", "G k"],
    ["", "g 3 g g j enter"],
    ["", "/"],
    ["1059", "enter N"],
    ["", "9 9 u"],
    ["", "g 5 g g c c"],
    ["SELECT * FROM public.customers;", "escape enter g 6 y y"],
    ["", "g 5 g g c c"],
    ["SELECT * FROM public.orders;", "escape enter g 6 p"],
    ["", "g 5 g g c c"],
    ["SELECT * FROM public.v_monthly_revenue;", "escape enter g 6 o"],
  ]
  for (const [text, keys] of steps) {
    ui.terminal.type(text)
    for (const key of keys.split(" ")) {
      ui.press(key)
      if (key === "enter") {
        await ui.settle()
      }
    }
    await ui.settle()
    console.log(keys, ui.screen(), ui.app.state.grid?.row, ui.app.state.grid?.newCount)
    for (const change of ui.app.state.queue.changes) {
      console.log(JSON.stringify(change))
    }
    for (const { message } of ui.app.state.notifications) {
      console.log(message)
    }
    ui.app.state.notifications = []
  }
}
