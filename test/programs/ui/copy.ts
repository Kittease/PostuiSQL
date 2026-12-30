// Copies from the grid: a value, rows, a selection, each format, rows to read, and refusals.
import { openSample } from "../../../src/ui/demo.ts"
import { openUiTest } from "../../helpers/ui.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  "Copied the value.",
  "id\tcustomer_id\tstatus\ttotal\tcurrency\titems\tshipped_at\tcreated_at",
  "Copied 3 rows.",
  '"shipped_at":null',
  "INSERT INTO public.orders (customer_id, ",
  "Copied 2 rows as SQL, without 1 hidden column.",
  "Copied inside PostuiSQL only.",
  "kept 1 of 8 fields from orders",
]

export async function run(): Promise<void> {
  const ui = openUiTest({ columns: 160, rows: 50 })
  await ui.settle()
  ui.app.run(() => openSample(ui.app))
  await ui.settle()
  const { clipboard } = ui.services
  const go = async (keys: string) => {
    ui.press(...keys.split(" "))
    await ui.settle()
    const messages = ui.app.state.notifications.map(({ message }) => message)
    console.log(keys, messages.join(" "), ui.app.state.grid?.selectedCount, clipboard.text)
  }
  await go("y")
  await go("y")
  await go("j 3 y y")
  await go("space j space y")
  for (const format of ["c s v", "j s o n", "t s v"]) {
    await go(`V 2 j : c o p y space ${format} enter`)
  }
  await go("0 z c V k : c o p y space s q l enter")
  await go(": c o p y space x m l enter")
  await go("escape")
  clipboard.failNext(new Error("xclip is missing."))
  await go("2 j 1 y")
  await go("escape")
  const { rows } = ui.app.state.copy
  const relation = rows?.sources[0]?.relation.name
  console.log(`kept ${rows?.rows.length} of ${rows?.fields.length} fields from ${relation}`)
}
