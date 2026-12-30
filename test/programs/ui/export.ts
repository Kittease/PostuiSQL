// Exports from the grid: every row, a selection, each format, a file to replace, and refusals.
import { openSample } from "../../../src/ui/demo.ts"
import { openUiTest } from "../../helpers/ui.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  "Exported 64 rows to all.csv.",
  "id,customer_id,status,total,currency,items,shipped_at,created_at",
  "Exported 3 rows to some.json.",
  "Exported 2 rows to some.sql, without 1 hidden column.",
  "INSERT INTO public.orders (customer_id, ",
  "Replace the file?",
  "Export every row as CSV",
  "Export failed",
  "writing 0",
]

export async function run(): Promise<void> {
  const ui = openUiTest({ columns: 160, rows: 50 })
  await ui.settle()
  ui.app.run(() => openSample(ui.app))
  await ui.settle()
  const { files } = ui.services
  const go = async (keys: string) => {
    ui.press(...keys.split(" "))
    await ui.settle()
    const messages = ui.app.state.notifications.map(({ message }) => message)
    const titles = ui.app.state.dialogs.map(({ title }) => title)
    console.log(keys, messages.join(" "), titles.join(), ui.app.state.grid?.selectedCount)
  }
  const show = (name: string) => {
    for (const [path, text] of files.contents) {
      if (path.endsWith(name)) {
        console.log(text)
      }
    }
  }
  await go(": e x p o r t space c s v space a l l . c s v enter")
  show("all.csv")
  await go("V 2 j : e x p o r t space j s o n space s o m e . j s o n enter")
  show("some.json")
  await go("0 z c V k : e x p o r t space s q l space s o m e . s q l enter")
  show("some.sql")
  await go(": e x p o r t space c s v space a l l . c s v enter")
  await go("n")
  await go("escape")
  await go(": e x p o r t space c s v enter")
  files.failNext(new Error("The disk is full."))
  await go("enter")
  await go("enter")
  await go(": e x p o r t space x m l enter")
  console.log("writing", files.writing)
}
