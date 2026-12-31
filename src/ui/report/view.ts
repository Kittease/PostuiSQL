// Draws a report as a dashboard: a box for each block, with its chart or what went wrong.
import { drawBox, truncate, widthOf } from "tui"
import { drawChart } from "../charts/index.ts"
import { formatNumber } from "../charts/numbers.ts"
import { drawScrolledTable, type TableScroll } from "../charts/scrolled-table.ts"
import { type Area, put, putMessage } from "../draw.ts"
import { writeTime } from "../duration.ts"
import { type BlockLine, lineOf, linesOf, visibleLines } from "./layout.ts"
import { readingOrder } from "./move.ts"
import { rowLimit } from "./query.ts"
import type { BlockPlace, BlockState, OpenedReport } from "./report.state.ts"

/** The name of the dashboard in the contexts of the keymap. */
export const reportComponent = "report"

/** The name of the block that is shown alone in the contexts of the keymap. */
export const blockComponent = "report-block"

/** What has the keys: all the blocks, or the one that is shown alone. */
export function reportContext({ zoom }: OpenedReport): string {
  return zoom === null ? reportComponent : blockComponent
}

function writeInterval(seconds: number): string {
  if (seconds % 3600 === 0) {
    return `${seconds / 3600} h`
  }
  return seconds % 60 === 0 ? `${seconds / 60} min` : `${seconds} s`
}

/** Says that what a block shows is the result of before, until its query ends. */
function staleMark({ activity, chart, error }: BlockState): string {
  if (activity === "idle" || (chart === null && error === null)) {
    return ""
  }
  return activity === "running" ? " (running)" : " (waiting)"
}

/** The title of the panel: the report, or the block that is shown alone. */
export function dashboardTitle(opened: OpenedReport): string {
  const state = opened.zoom === null ? undefined : opened.blocks.at(opened.focused)
  return `Report · ${state === undefined ? opened.title : state.title + staleMark(state)}`
}

/** What the border of the panel says: how many blocks there are, and when they were refreshed. */
export function dashboardFooter(opened: OpenedReport): string {
  const { blocks, refreshedAt, refreshSeconds, focused, zoom } = opened
  const { length } = blocks
  if (length === 0) {
    return ""
  }
  const running = blocks.findIndex(({ activity }) => activity === "running")
  if (running >= 0) {
    return `refreshing ${running + 1} of ${length}`
  }
  const failed = blocks.filter(({ error }) => error !== null).length
  const count = length === 1 ? "1 block" : `${length} blocks`
  const parts = [failed === 0 ? count : `${failed} of ${count} failed`]
  if (zoom !== null) {
    parts[0] = `block ${readingOrder(opened).indexOf(focused) + 1} of ${length}`
    if (blocks.at(focused)?.cut === true) {
      parts.push(cutNote)
    }
  }
  parts.push(refreshedAt === null ? "not refreshed" : `refreshed ${writeTime(refreshedAt)}`)
  if (refreshSeconds !== null) {
    parts.push(`every ${writeInterval(refreshSeconds)}`)
  }
  return parts.join(" · ")
}

/** What a block says before its first result. */
function waitingMessage({ activity }: BlockState, isConnected: boolean): string {
  switch (activity) {
    case "running":
      return "Running the query…"
    case "waiting":
      return "Waiting for its turn…"
    case "idle":
      return isConnected
        ? "Not run yet. Refresh the report to run it."
        : "Not connected. It runs once you connect to a profile."
  }
}

/** Said of a block whose query has more rows than those that were read. */
const cutNote = `first ${formatNumber(rowLimit, 0)} rows`

/**
 * Draws what a block has to show: its chart, or why there is none.
 *
 * @param scroll how far it is scrolled when it is shown alone, or null among the others.
 */
function drawResult(
  area: Area,
  state: BlockState,
  isConnected: boolean,
  scroll: TableScroll | null,
): void {
  const { theme } = area
  const { block, chart, error } = state
  if (error !== null) {
    putMessage(area, `Failed: ${error}`, { fg: theme.error })
  } else if (chart === null) {
    putMessage(area, waitingMessage(state, isConnected))
  } else if (scroll === null || chart.table === null) {
    drawChart(area, block.chart.type, chart)
  } else if (!drawScrolledTable(area, chart.table, scroll)) {
    put(area, 0, 0, truncate("too small", area.rect.columns), { fg: theme.muted })
  }
}

function drawBlock(area: Area, state: BlockState, focused: boolean, isConnected: boolean): void {
  const { frame, theme, rect } = area
  const { title, cut } = state
  // Two borders, so that the block with the focus is not told by its colour alone.
  const inner = drawBox(frame.cells, rect, {
    border: focused ? "heavy" : "rounded",
    style: frame.styles.style({
      bg: theme.background,
      fg: focused ? theme.focus : theme.border,
    }),
  })
  const mark = staleMark(state)
  const room = rect.columns - 6
  const named = truncate(title, Math.max(0, room - (widthOf(mark) < room / 2 ? widthOf(mark) : 0)))
  const end = put(area, 2, 0, ` ${named}`, {
    fg: focused ? theme.text : theme.muted,
    bold: focused,
  })
  const marked = widthOf(named + mark) <= room ? mark : ""
  put(area, end, 0, `${marked} `, { fg: theme.muted })
  if (cut) {
    const note = ` ${cutNote} `
    if (widthOf(note) <= rect.columns - 4) {
      put(area, rect.columns - 2 - widthOf(note), rect.rows - 1, note, { fg: theme.warning })
    }
  }
  const inside: Area = {
    frame,
    theme,
    rect: {
      x: inner.x + 1,
      y: inner.y,
      columns: Math.max(0, inner.columns - 2),
      rows: inner.rows,
    },
  }
  drawResult(inside, state, isConnected, null)
}

function countBlocks(lines: readonly BlockLine[]): string {
  const count = lines.flat().length
  return count === 1 ? "1 block" : `${count} blocks`
}

/**
 * Draws the blocks of a report, or as many lines of them as there is room for. The one that is shown
 * alone has all of it, without a box: the border of the panel has its title.
 */
export function drawDashboard(
  area: Area,
  opened: OpenedReport,
  focused: boolean,
  isConnected: boolean,
): void {
  const { frame, theme, rect } = area
  const { columns, rows } = rect
  const blocks = opened.written()
  opened.columns = columns
  opened.places = []
  if (blocks.length === 0) {
    putMessage(
      area,
      "This report has no block to show. Add one: it runs a query and draws its rows.",
    )
    return
  }
  const alone = opened.zoom === null ? undefined : opened.blocks.at(opened.focused)
  if (alone !== undefined) {
    drawResult(area, alone, isConnected, opened.zoom)
    return
  }
  const places: BlockPlace[] = []
  const lines = linesOf(blocks, columns)
  const current = lineOf(lines, opened.focused)
  let view = visibleLines(blocks, lines, current, opened.first, rows)
  const isWhole = view.heights.length === lines.length
  if (!isWhole) {
    // The last row says what is not in view.
    view = visibleLines(blocks, lines, current, opened.first, rows - 1)
  }
  opened.first = view.first
  let top = 0
  for (const [index, wanted] of view.heights.entries()) {
    const height = Math.min(wanted, (isWhole ? rows : rows - 1) - top)
    for (const { block, x, columns: width } of lines.at(view.first + index) ?? []) {
      const state = opened.blocks.at(block)
      if (state !== undefined && height > 0) {
        const place = { x: rect.x + x, y: rect.y + top, columns: width, rows: height }
        const isFocused = focused && block === opened.focused
        drawBlock({ frame, theme, rect: place }, state, isFocused, isConnected)
        places.push({ block, x, y: top, columns: width, rows: height })
      }
    }
    top += height
  }
  opened.places = places
  if (!isWhole) {
    const above = lines.slice(0, view.first)
    const below = lines.slice(view.first + view.heights.length)
    const parts = [
      ...(above.length > 0 ? [`↑ ${countBlocks(above)}`] : []),
      ...(below.length > 0 ? [`↓ ${countBlocks(below)}`] : []),
    ]
    put(area, 0, rows - 1, truncate(parts.join(" · "), columns), { fg: theme.muted })
  }
}
