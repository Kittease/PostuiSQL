import { putMessage } from "../draw.ts"
import { drawGrid, gridPosition } from "../grid/draw.ts"
import { gridComponent } from "../grid/grid.actions.ts"
import type { PanelArea, ResultsTab } from "../panel.ts"

export const order = 10

function draw(area: PanelArea): void {
  const { grid } = area.state
  if (grid === null) {
    putMessage(area, "The rows will appear here.")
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
