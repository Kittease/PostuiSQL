// The form of the parameters: types from the header, errors, the last values, `:params`.
import { createFakeServices } from "../../../src/core/fakes/index.ts"
import { focusPanel, openObject } from "../../../src/ui/actions.ts"
import { openUiTest } from "../../helpers/ui.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  "‹ paid ›",
  '"soon" is not a valid date.',
  "SELECT in 0 ms",
  "from orders where status = $1 and created_at > $2",
  "$3 cannot be given a value.",
  'syntax error at or near ":oops"',
]

const sql = [
  "-- @param status order_status = paid",
  "-- @param since date = soon",
  "select id from orders where status = :status and created_at > :since;",
  "select $3;",
  ":oops;",
].join("\n")

export async function run(): Promise<void> {
  const ui = openUiTest({ services: createFakeServices() })
  await ui.settle()
  ui.press("enter")
  await ui.settle()
  ui.update((state) => {
    openObject(state, { kind: "query", title: "scratch" }, sql)
    focusPanel(state, "sql")
  })
  const press = async (keys: string, typed = "") => {
    ui.press(...keys.split(" "))
    ui.terminal.type(typed)
    await ui.settle()
    console.log(keys, typed, ui.screen())
  }
  await press("3 G enter")
  await press("enter")
  await press("ctrl+u", "2026-01-02")
  await press("enter")
  ui.press(":")
  ui.terminal.type("params")
  await press("enter")
  await press("l enter")
  await press("G k enter")
  ui.advance(9000)
  await press("G enter", "x")
  await press("enter")
  console.log(ui.services.connections.current?.statements.join(" | "))
}
