// The Explain tab with plans that lack costs, rows or times, as other engines give them.
import { focusPanel } from "../../../src/ui/actions.ts"
import { showPlan } from "../../../src/ui/explain/explain.ts"
import { type BareNode, barePlan } from "../../../src/ui/explain/testing.ts"
import { openUiTest } from "../../helpers/ui.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  "│ Only planned · select 1",
  "Nothing more is known of this node.",
  "│ Total cost 20.00 · only planned",
  "→7",
]

export async function run(): Promise<void> {
  const plans: readonly BareNode[] = [
    { label: "QUERY PLAN", below: [{ label: "SCAN orders" }] },
    { label: "Sort", cost: 20, below: [{ label: "Scan", expected: 3 }] },
    { label: "Join", ms: 4, below: [{ label: "Lookup", cost: 900, rows: 7 }] },
  ]
  for (const [index, plan] of plans.entries()) {
    const ui = openUiTest({ columns: 160, rows: 30 })
    await ui.settle()
    ui.update((state) => {
      focusPanel(state, "results")
      showPlan(state, state.buffers.active, "select 1", index === 2, barePlan(plan))
    })
    console.log(ui.screen())
    for (const key of ["enter", "escape", "j"]) {
      ui.press(key)
      await ui.settle()
      console.log(key, ui.screen())
    }
  }
}
