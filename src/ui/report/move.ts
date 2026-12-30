// Moves among the blocks of the report that is open.
import type { Direction } from "../actions.ts"
import type { PanelMouse } from "../panel.ts"
import { blockBeside, linesOf } from "./layout.ts"
import type { OpenedReport } from "./report.state.ts"

/** Moves to the block on that side, as many times as the count. */
export function moveBlock(opened: OpenedReport, direction: Direction, count: number): void {
  const lines = linesOf(opened.written(), opened.columns)
  for (let step = 0; step < count; step++) {
    const next = blockBeside(lines, opened.focused, direction)
    if (next === opened.focused) {
      return
    }
    opened.focused = next
  }
}

/**
 * The wheel goes to the next or the previous line of blocks, which scrolls those that do not fit. A
 * click only gives the focus to the report.
 */
export const reportMouse: PanelMouse = {
  click: () => null,
  scroll: ({ state }, distance) => {
    const { opened } = state.report
    if (opened !== null) {
      moveBlock(opened, distance < 0 ? "k" : "j", 1)
    }
  },
}
