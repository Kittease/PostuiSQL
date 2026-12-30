import { drawExplain } from "../explain/draw.ts"
import { currentRow, openNode } from "../explain/explain.ts"
import { summaryOf } from "../explain/plan-rows.ts"
import type { ResultsTab } from "../panel.ts"

export const order = 40

/** How the server runs the statement. */
export const explainTab: ResultsTab = {
  id: "explain",
  title: "Explain",
  footer: (state) => {
    const row = currentRow(state)
    return row === null ? "" : summaryOf(row)
  },
  list: ({ explain }) => (explain.shown === null ? null : explain.list),
  openItem: openNode,
  draw: drawExplain,
}
