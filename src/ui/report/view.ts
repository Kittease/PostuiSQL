// Draws a report as a dashboard: a box for each block, with its chart or what went wrong.
import { drawBox, truncate, widthOf } from "tui"
import { drawChart } from "../charts/index.ts"
import { formatNumber } from "../charts/numbers.ts"
import { type Area, put, putMessage } from "../draw.ts"
import { type BlockLine, lineOf, linesOf, visibleLines } from "./layout.ts"
import { rowLimit } from "./query.ts"
import type { BlockState, OpenedReport } from "./report.state.ts"

/** The name of the dashboard in the contexts of the keymap. */
export const reportComponent = "report"

function twoDigits(value: number): string {
  return String(value).padStart(2, "0")
}

/** The time of the day where the user is, such as `14:05:09`. */
function timeOf(ms: number): string {
  const date = new Date(ms)
  return [date.getHours(), date.getMinutes(), date.getSeconds()].map(twoDigits).join(":")
}

function writeInterval(seconds: number): string {
  if (seconds % 3600 === 0) {
    return `${seconds / 3600} h`
  }
  return seconds % 60 === 0 ? `${seconds / 60} min` : `${seconds} s`
}

/** What the border of the panel says: how many blocks there are, and when they were refreshed. */
export function dashboardFooter({ blocks, refreshedAt, refreshSeconds }: OpenedReport): string {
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
  parts.push(refreshedAt === null ? "not refreshed" : `refreshed ${timeOf(refreshedAt)}`)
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

function drawBlock(area: Area, state: BlockState, focused: boolean, isConnected: boolean): void {
  const { frame, theme, rect } = area
  const { block, title, activity, chart, error, cut } = state
  // Two borders, so that the block with the focus is not told by its colour alone.
  const inner = drawBox(frame.cells, rect, {
    border: focused ? "heavy" : "rounded",
    style: frame.styles.style({
      bg: theme.background,
      fg: focused ? theme.focus : theme.border,
    }),
  })
  // What is shown is the result of before, until the query ends.
  const isStale = activity !== "idle" && (chart !== null || error !== null)
  const mark = isStale ? (activity === "running" ? " (running)" : " (waiting)") : ""
  const room = rect.columns - 6
  const named = truncate(title, Math.max(0, room - (widthOf(mark) < room / 2 ? widthOf(mark) : 0)))
  const end = put(area, 2, 0, ` ${named}`, {
    fg: focused ? theme.text : theme.muted,
    bold: focused,
  })
  const marked = widthOf(named + mark) <= room ? mark : ""
  put(area, end, 0, `${marked} `, { fg: theme.muted })
  if (cut) {
    const note = ` first ${formatNumber(rowLimit, 0)} rows `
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
  if (error !== null) {
    putMessage(inside, `Failed: ${error}`, { fg: theme.error })
  } else if (chart !== null) {
    drawChart(inside, block.chart.type, chart)
  } else {
    putMessage(inside, waitingMessage(state, isConnected))
  }
}

function countBlocks(lines: readonly BlockLine[]): string {
  const count = lines.flat().length
  return count === 1 ? "1 block" : `${count} blocks`
}

/** Draws the blocks of a report, or as many lines of them as there is room for. */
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
  if (blocks.length === 0) {
    putMessage(
      area,
      "This report has no block to show. Add one: it runs a query and draws its rows.",
    )
    return
  }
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
      }
    }
    top += height
  }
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
