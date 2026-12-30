// The key of the Explain tab. Those that move in the plan and open a node are the keys of lists.
import type { Action } from "../keymap/keymap.ts"
import type { App } from "../panel.ts"
import { activeTab } from "../tabs/index.ts"
import { copyPlan } from "./explain.ts"

/** Copying the plan. */
export function explainActions(app: App): readonly Action[] {
  const { state } = app
  const isShown = () => state.report.opened === null && activeTab(state).id === "explain"
  return [
    {
      id: "explain.copy",
      description: "copy the plan as JSON",
      hint: { label: "copy the plan", when: () => isShown() && state.explain.shown !== null },
      bindings: [{ context: "panel:results", keys: "y" }],
      yields: () => !isShown(),
      run: () => {
        if (isShown()) {
          copyPlan(app)
        }
      },
    },
  ]
}
