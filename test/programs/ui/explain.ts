// The Explain tab: a plan that is measured, scrolled, opened and copied, and one that is refused.
import { focusPanel, openObject } from "../../../src/ui/actions.ts"
import { deepPlan, servicesWithPlan } from "../../../src/ui/explain/testing.ts"
import { openUiTest } from "../../helpers/ui.ts"

const sql = "update orders set total = 0"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  "Total 30.0 ms",
  "Measured in 30.0 ms. What it changed was undone.",
  "29› Node 30",
  "Time: 30.0 ms, 1.00 ms (3%) of its own",
  "copied true",
  `BEGIN | EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${sql} | ROLLBACK`,
  "This profile is read-only",
]

export async function run(): Promise<void> {
  const plan = deepPlan(30)
  for (const profile of ["enter", "j j enter"]) {
    const services = servicesWithPlan(sql, plan)
    const ui = openUiTest({ columns: 160, rows: 30, services })
    await ui.settle()
    ui.press(...profile.split(" "))
    await ui.settle()
    ui.update((state) => {
      openObject(state, { kind: "query", title: "scratch" }, sql)
      focusPanel(state, "results")
    })
    for (const line of ["explain analyze", "explain"]) {
      ui.press(":")
      ui.terminal.type(line)
      ui.press("enter")
      await ui.settle()
      console.log(line, ui.screen())
      for (const keys of ["G", "g g", "enter", "escape", "y"]) {
        ui.press(...keys.split(" "))
        await ui.settle()
        console.log(keys, ui.screen())
      }
      ui.advance(10_000)
    }
    console.log("copied", services.clipboard.text === plan)
    console.log(services.connections.current?.statements.join(" | "))
  }
}
