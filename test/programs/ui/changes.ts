// The queued changes: their list, their marks in the grid, the way to their row, the questions.
import { openSample } from "../../../src/ui/demo.ts"
import { openUiTest } from "../../helpers/ui.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  "- #1060",
  "Drop 3 changes from the queue?",
  "3 changes not written to the database yet.",
  "row 1 of ~48000000 · id bigint",
]

export async function run(): Promise<void> {
  const ui = openUiTest()
  await ui.settle()
  ui.app.run(() => openSample(ui.app))
  await ui.settle()
  ui.update(({ queue }) => {
    const relation = { schema: "public", name: "orders" }
    const key = (value: string) => [{ column: "id", value }]
    const status = {
      column: "status",
      from: "refunded",
      to: { kind: "value", value: "漢字" },
    } as const
    queue.update({ kind: "stored", relation, key: key("1062") }, status)
    queue.delete({ kind: "stored", relation, key: key("1060") })
    queue.insert({ schema: "audit", name: "events" }, [{ column: "note", to: { kind: "default" } }])
    queue.insert(relation, [{ column: "note", to: { kind: "value", value: null } }])
  })
  for (const keys of [
    "g 3",
    "j enter",
    "u",
    "ctrl+r",
    "g 3",
    "2 x",
    "u",
    "q",
    "enter",
    "escape",
    "D",
    "enter",
    "u",
    "G enter",
    "q",
    "j enter",
  ]) {
    ui.press(...keys.split(" "))
    await ui.settle()
    console.log(keys, ui.screen(), ui.app.state.queue.changes.length, ui.stops())
  }
}
