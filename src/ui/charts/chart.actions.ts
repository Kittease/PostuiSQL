// The key of the Chart tab.
import type { Action } from "../keymap/keymap.ts"
import type { App } from "../panel.ts"
import { chartComponent, editChart } from "./chart-form.ts"

/** Choosing how the rows are drawn. */
export function chartActions(app: App): readonly Action[] {
  return [
    {
      id: "chart.settings",
      description: "choose the type and the columns of the chart",
      hint: { label: "chart settings" },
      bindings: [{ context: `component:${chartComponent}`, keys: "c" }],
      run: () => app.run(() => editChart(app)),
    },
  ]
}
