import { goToLine, scrollList } from "../components/list.ts"
import { drawExplain, headingRows } from "../explain/draw.ts"
import { currentRow, openNode } from "../explain/explain.ts"
import { summaryOf } from "../explain/plan-rows.ts"
import type { PanelMouse, ResultsTab } from "../panel.ts"

export const order = 40

/** The mouse on the nodes, which start below the heading. */
const mouse: PanelMouse = {
  click: ({ state }, { row }) => {
    goToLine(state.explain.list, row - headingRows)
    return null
  },
  scroll: ({ state }, distance) => scrollList(state.explain.list, distance),
}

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
  mouse: ({ explain }) => (explain.shown === null ? null : mouse),
  draw: drawExplain,
}
