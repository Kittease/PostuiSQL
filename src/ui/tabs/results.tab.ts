import { truncate, wrap } from "tui"
import { put, putMessage } from "../draw.ts"
import { drawChips } from "../filter/chips.ts"
import { drawGrid, gridPosition } from "../grid/draw.ts"
import { gridComponent } from "../grid/grid.actions.ts"
import { gridMouse } from "../grid/mouse.ts"
import { drawLogo } from "../logo.ts"
import type { PanelArea, PanelMouse, ResultsTab } from "../panel.ts"
import { linesAboveRows, type ReportLine, reportOf } from "../run/report.ts"
import type { AppState } from "../state.ts"

export const order = 10

/** The fewest rows left for the grid, its header included, for the filters to be written above. */
const leastGridRows = 3

/** The transaction of the user. The one that a report runs its queries in is not theirs. */
function transactionOf({ session, report }: AppState) {
  return report.refreshing > 0 ? "idle" : (session.connection?.transactionState ?? "idle")
}

/** Wraps lines to a width, and cuts them to that many rows. The last one says that there was more. */
function fitLines(lines: readonly ReportLine[], width: number, rows: number): ReportLine[] {
  const columns = Math.max(1, width)
  const wrapped = lines.flatMap(({ text, tone }) =>
    wrap(text, columns).map((part): ReportLine => ({ text: part, tone })),
  )
  const shown = wrapped.slice(0, Math.max(0, rows))
  return shown.map(({ text, tone }, row): ReportLine => {
    const isCut = row === shown.length - 1 && shown.length < wrapped.length
    return { text: isCut ? truncate(`${text} …`, columns) : text, tone }
  })
}

/** Writes lines from the top of the area. */
function drawLines(area: PanelArea, lines: readonly ReportLine[]): void {
  for (const [row, { text, tone }] of lines.entries()) {
    put(area, 0, row, text, { fg: area.theme[tone] })
  }
}

/** What is above the grid. */
interface AboveGrid {
  readonly lines: readonly ReportLine[]
  /** Whether the filters are on a line of their own, after the others. */
  readonly showsChips: boolean
  /** How many rows all of it takes. */
  readonly used: number
}

/** What is above the grid, in a place of that size. The lines leave it at least half of the rows. */
function aboveGrid(state: AppState, columns: number, rows: number): AboveGrid {
  const all = linesAboveRows(state.run, transactionOf(state), state.notifications)
  const lines = fitLines(all, columns, Math.floor(rows / 2))
  const showsChips = state.filter.chips.length > 0 && rows - lines.length > leastGridRows
  return { lines, showsChips, used: lines.length + (showsChips ? 1 : 0) }
}

/** Writes what the last run did, when there are no rows to show. */
function drawReport(area: PanelArea): void {
  const { rect, state } = area
  const isRunning = state.run.running && state.run.buffer === state.buffers.active
  if (isRunning && state.busy.length > 0) {
    putMessage(area, "The statement is running. Its result will appear here.")
    return
  }
  const lines = reportOf(state.run, transactionOf(state))
  if (lines.length === 0) {
    // Blocks turned into ASCII characters would not look like anything.
    if (state.settings.ui.glyphs === "ascii" || !drawLogo(area)) {
      putMessage(area, "The rows will appear here.")
    }
    return
  }
  drawLines(area, fitLines(lines, rect.columns, rect.rows))
}

function draw(area: PanelArea): void {
  const { frame, theme, rect, state, focused } = area
  const { grid } = state
  if (grid === null) {
    drawReport(area)
    return
  }
  const { x, y, columns, rows } = rect
  const { lines, showsChips, used } = aboveGrid(state, columns, rows)
  drawLines(area, lines)
  if (showsChips) {
    const line = { x, y: y + lines.length, columns, rows: 1 }
    drawChips({ frame, theme, rect: line }, state.filter.chips)
  }
  const below = { x, y: y + used, columns, rows: rows - used }
  drawGrid({ frame, theme, rect: below }, grid, focused)
}

/** The mouse on the grid, which starts below the lines and the filters. */
const mouse: PanelMouse = {
  click: (app, { column, row, columns, rows }) => {
    const { used } = aboveGrid(app.state, columns, rows)
    return row < used
      ? null
      : gridMouse.click(app, { column, row: row - used, columns, rows: rows - used })
  },
  scroll: gridMouse.scroll,
}

/** The rows of the statement. */
export const resultsTab: ResultsTab = {
  id: "results",
  title: "Results",
  footer: ({ grid }) => (grid === null ? "" : gridPosition(grid)),
  component: ({ grid }) => (grid === null ? null : gridComponent),
  mode: ({ grid }) => (grid?.isSelectingRange === true ? "visual" : null),
  mouse: ({ grid }) => (grid === null ? null : mouse),
  draw,
}
