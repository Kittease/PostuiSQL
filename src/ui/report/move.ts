// Moves among the blocks of the report that is open.
import type { Direction } from "../actions.ts"
import type { PanelMouse, PointedCell } from "../panel.ts"
import { blockBeside, linesOf } from "./layout.ts"
import type { BlockPlace, OpenedReport } from "./report.state.ts"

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

/** The indexes of the blocks as they are read: row by row, and from left to right. */
export function readingOrder(opened: OpenedReport): readonly number[] {
  const rows = opened.blocks.map(({ block }) => block.row)
  return rows.map((_, index) => index).sort((a, b) => (rows[a] ?? 0) - (rows[b] ?? 0) || a - b)
}

/** Shows another block alone: the one that many places further, or before when it is negative. */
export function zoomBeside(opened: OpenedReport, distance: number): void {
  const order = readingOrder(opened)
  const at = order.indexOf(opened.focused)
  const next = order.at(Math.max(0, Math.min(at + distance, order.length - 1))) ?? opened.focused
  if (next !== opened.focused) {
    opened.focused = next
    opened.zoomBlock()
  }
}

/** The block that is drawn at a place, or null. */
function blockAt({ places }: OpenedReport, { column, row }: PointedCell): BlockPlace | null {
  const found = places.find(
    ({ x, y, columns, rows }) => column >= x && column < x + columns && row >= y && row < y + rows,
  )
  return found ?? null
}

/**
 * A click goes to a block, and a double click shows it alone, or all of them again. The wheel goes
 * to the next or the previous line of blocks, which scrolls those that do not fit, or scrolls the
 * table that is shown alone.
 */
export const reportMouse: PanelMouse = {
  click: ({ state }, at) => {
    const { opened } = state.report
    const place = opened === null ? null : blockAt(opened, at)
    if (opened !== null && place !== null) {
      opened.focused = place.block
    }
    return null
  },
  doubleClick: ({ state }, at) => {
    const { opened } = state.report
    if (opened === null) {
      return
    }
    if (opened.zoom !== null) {
      opened.zoom = null
    } else if (blockAt(opened, at) !== null) {
      opened.zoomBlock()
    }
  },
  scroll: ({ state }, distance) => {
    const { opened } = state.report
    if (opened === null) {
      return
    }
    if (opened.zoom === null) {
      moveBlock(opened, distance < 0 ? "k" : "j", 1)
    } else {
      opened.scrolled()?.scroll(distance)
    }
  },
}
