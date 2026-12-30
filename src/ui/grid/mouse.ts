// What the mouse does on the grid.
import { notify } from "../actions.ts"
import type { PanelMouse } from "../panel.ts"
import { boxColumn, gutterColumns } from "./draw.ts"

/**
 * A click goes to a cell, or toggles the box of a row or the one of the header. A double click on a
 * cell does what Enter does there: it edits the cell.
 */
export const gridMouse: PanelMouse = {
  click: ({ state }, { column, row }) => {
    const { grid } = state
    if (grid === null) {
      return null
    }
    // The space on both sides of the box too: one cell is hard to hit.
    const onBox = Math.abs(column - boxColumn) <= 1
    if (row === 0) {
      if (onBox) {
        grid.toggleAll()
      }
      return null
    }
    const index = grid.rowOnLine(row - 1)
    if (index === null) {
      return null
    }
    if (onBox) {
      const refusal = grid.toggleRow(index)
      if (refusal !== null) {
        notify(state, refusal, "warning")
      }
      return null
    }
    grid.goToRow(index)
    const pointed = grid.columnAt(column - gutterColumns)
    if (pointed === null) {
      return null
    }
    grid.goToColumn(pointed)
    return "enter"
  },
  scroll: ({ state }, distance) => state.grid?.scrollRows(distance),
}
