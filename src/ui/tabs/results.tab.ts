import { truncate, wrap } from "tui"
import { put, putMessage } from "../draw.ts"
import { drawChips } from "../filter/chips.ts"
import { drawGrid, gridPosition } from "../grid/draw.ts"
import { gridComponent } from "../grid/grid.actions.ts"
import type { PanelArea, ResultsTab } from "../panel.ts"
import { linesAboveRows, type ReportLine, reportOf } from "../run/report.ts"
import type { AppState } from "../state.ts"

export const order = 10

/** The fewest rows left for the grid, its header included, for the filters to be written above. */
const leastGridRows = 3

/** The transaction of the user. The one that a report runs its queries in is not theirs. */
function transactionOf({ session, report }: AppState) {
  return report.refreshing > 0 ? "idle" : (session.connection?.transactionState ?? "idle")
}

/**
 * Writes lines from the top of the area, in at most that many rows of the screen. Returns how many
 * it took.
 */
function drawLines(area: PanelArea, lines: readonly ReportLine[], rows: number): number {
  const { rect, theme } = area
  const columns = Math.max(1, rect.columns)
  const wrapped = lines.flatMap(({ text, tone }) =>
    wrap(text, columns).map((part): ReportLine => ({ text: part, tone })),
  )
  const shown = wrapped.slice(0, Math.max(0, rows))
  for (const [row, { text, tone }] of shown.entries()) {
    // The last row says that there was more.
    const isCut = row === shown.length - 1 && shown.length < wrapped.length
    put(area, 0, row, isCut ? truncate(`${text} …`, columns) : text, { fg: theme[tone] })
  }
  return shown.length
}

/** Writes what the last run did, when there are no rows to show. */
function drawReport(area: PanelArea): void {
  const { rect, state } = area
  if (state.run.running && state.busy.length > 0) {
    putMessage(area, "The statement is running. Its result will appear here.")
    return
  }
  const lines = reportOf(state.run, transactionOf(state))
  if (lines.length === 0) {
    putMessage(area, "The rows will appear here.")
    return
  }
  drawLines(area, lines, rect.rows)
}

function draw(area: PanelArea): void {
  const { frame, theme, rect, state, focused } = area
  const { grid } = state
  if (grid === null) {
    drawReport(area)
    return
  }
  const lines = linesAboveRows(state.run, transactionOf(state), state.notifications)
  // At least half of the panel stays for the rows.
  let used = drawLines(area, lines, Math.floor(rect.rows / 2))
  const { x, y, columns, rows } = rect
  const { chips } = state.filter
  if (chips.length > 0 && rows - used > leastGridRows) {
    drawChips({ frame, theme, rect: { x, y: y + used, columns, rows: 1 } }, chips)
    used++
  }
  const below = { x, y: y + used, columns, rows: rows - used }
  drawGrid({ frame, theme, rect: below }, grid, focused)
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
