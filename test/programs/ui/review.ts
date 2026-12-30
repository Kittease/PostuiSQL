// The review of the queue: its SQL, a failure, the way to the change, a cancellation, a success.
import { openSample } from "../../../src/ui/demo.ts"
import { openUiTest } from "../../helpers/ui.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  "Review 3 changes",
  "~ UPDATE public.orders",
  "Failed: public.orders #1060",
  "! DELETE FROM public.orders",
  "results 4",
  "Cancelled. Nothing was written.",
  "2 changes applied.",
  "There is nothing to apply.",
]

export async function run(): Promise<void> {
  const ui = openUiTest()
  await ui.settle()
  ui.app.run(() => openSample(ui.app))
  await ui.settle()
  const { state } = ui.app
  ui.update(({ queue }) => {
    const relation = { schema: "public", name: "orders" }
    const key = (value: string) => [{ column: "id", value }]
    const status = {
      column: "status",
      from: "refunded",
      to: { kind: "value", value: "漢字\tl'été\n🎉" },
    } as const
    queue.update({ kind: "stored", relation, key: key("1062") }, status)
    queue.delete({ kind: "stored", relation, key: key("1060") }, [{ column: "status", value: "?" }])
    queue.insert({ schema: "public", name: "products" }, [
      { column: "sku", to: { kind: "value", value: "NEW" } },
      { column: "name", to: { kind: "value", value: "many words ".repeat(20) } },
      { column: "price", to: { kind: "value", value: "1.50" } },
      { column: "category", to: { kind: "value", value: "cables" } },
    ])
  })
  const show = (step: string) => {
    const { focus, grid, queue, review } = state
    console.log(step, focus, grid?.row, queue.changes.length, review === null, ui.screen())
  }
  for (const keys of ["g 3", "a", "2 j", "G", "enter", "a", "enter", "g 3", "x", "a"]) {
    ui.press(...keys.split(" "))
    await ui.settle()
    show(keys)
  }
  ui.services.data.pause()
  ui.press("enter")
  await new Promise<void>((resolve) => setTimeout(resolve, 10))
  ui.terminal.settle()
  show("applying")
  ui.press("ctrl+c")
  await ui.settle()
  show("ctrl+c")
  ui.services.data.resume()
  ui.advance(5000)
  ui.press("enter")
  await ui.settle()
  show("enter")
  ui.advance(5000)
  ui.press(":")
  ui.terminal.type("w")
  ui.press("enter")
  await ui.settle()
  show(":w")
}
