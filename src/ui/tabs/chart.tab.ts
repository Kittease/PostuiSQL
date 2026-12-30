import { type StyleInput, truncate, wrap } from "tui"
import { visible } from "../../core/index.ts"
import { chartComponent } from "../charts/chart-form.ts"
import { type ChartView, chartView, maxChartRows } from "../charts/current.ts"
import { drawChart } from "../charts/index.ts"
import { formatNumber } from "../charts/numbers.ts"
import { put } from "../draw.ts"
import type { PanelArea, ResultsTab } from "../panel.ts"
import type { AppState } from "../state.ts"

export const order = 30

/** Some text of the tab, with an empty row between it and the next one. */
interface Paragraph {
  readonly text: string
  readonly style: StyleInput
}

function drawParagraphs(area: PanelArea, paragraphs: readonly Paragraph[]): void {
  const columns = Math.max(1, area.rect.columns)
  let row = 0
  for (const { text, style } of paragraphs) {
    for (const line of wrap(text, columns)) {
      put(area, 0, row, truncate(line, columns), style)
      row++
    }
    row++
  }
}

/** Says how to give the query a chart. */
function drawUndefined(area: PanelArea, problem: string | null): void {
  const { theme } = area
  const muted: StyleInput = { fg: theme.muted }
  const first: Paragraph =
    problem === null
      ? { text: "This query has no chart.", style: muted }
      : { text: visible(problem), style: { fg: theme.error } }
  drawParagraphs(area, [
    first,
    { text: "A chart is a line above the statement:", style: {} },
    { text: "-- @chart bar x=month y=revenue", style: { fg: theme.success } },
    { text: "Run the statement, then press c here to choose its type and columns.", style: muted },
  ])
}

function drawView(area: PanelArea, view: ChartView): void {
  const { theme } = area
  if (view.kind === "undefined") {
    drawUndefined(area, view.problem)
    return
  }
  if (view.kind === "waiting") {
    const style = { fg: view.failed ? theme.error : theme.muted }
    drawParagraphs(area, [{ text: visible(view.message), style }])
    return
  }
  const { type, rows, data } = view
  if (data.problem === null || rows.rows.length === 0) {
    drawChart(area, type, data)
    return
  }
  const names = rows.fields.map(({ name }) => visible(name)).join(", ")
  drawParagraphs(area, [
    { text: visible(data.problem), style: { fg: theme.warning } },
    { text: truncate(`Columns of the result: ${names}`, 300), style: {} },
    { text: "Press c to change the chart.", style: { fg: theme.muted } },
  ])
}

function footer(state: AppState): string {
  const view = chartView(state)
  if (view.kind !== "chart" || view.data.problem !== null) {
    return ""
  }
  const { rows, more } = view.rows
  const count = rows.length === 1 ? "1 row" : `${formatNumber(rows.length, 0)} rows`
  return `${view.type} · ${more ? `the first ${formatNumber(maxChartRows, 0)} rows` : count}`
}

/** The rows of the last run, drawn as the `-- @chart` line of the SQL text says. */
export const chartTab: ResultsTab = {
  id: "chart",
  title: "Chart",
  footer,
  component: () => chartComponent,
  draw: (area) => drawView(area, chartView(area.state)),
}
