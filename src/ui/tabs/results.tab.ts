import { wrap } from "tui"
import { put, putMessage } from "../draw.ts"
import { drawGrid, gridPosition } from "../grid/draw.ts"
import { gridComponent } from "../grid/grid.actions.ts"
import type { PanelArea, ResultsTab } from "../panel.ts"
import { reportOf } from "../run/report.ts"

export const order = 10

/** Writes what the last run did, as long as no grid shows its rows. */
function drawReport(area: PanelArea): void {
  const { rect, state, theme } = area
  const lines = reportOf(state.run, state.session.connection?.transactionState ?? "idle")
  if (lines.length === 0) {
    putMessage(area, "The rows will appear here.")
    return
  }
  let row = 0
  for (const { text, tone } of lines) {
    for (const part of wrap(text, Math.max(1, rect.columns))) {
      put(area, 0, row, part, { fg: theme[tone] })
      row++
    }
  }
}

function draw(area: PanelArea): void {
  const { grid } = area.state
  if (grid === null) {
    drawReport(area)
  } else {
    drawGrid(area, grid, area.focused)
  }
}

/** The rows of the statement. */
export const resultsTab: ResultsTab = {
  id: "results",
  title: "Results",
  footer: ({ grid }) => (grid === null ? "" : gridPosition(grid)),
  component: ({ grid }) => (grid === null ? null : gridComponent),
  mode: ({ grid }) => (grid?.isSelectingRange === true ? "visual" : null),
  draw,
}
