// The chart of what is open: the `-- @chart` line of the SQL text, drawn with the rows of the last
// result. The text is the only place that says what the chart is, so what is typed there counts too.
import { parseSnippetHeader } from "../../config/snippet-header.ts"
import { type ChartSpec, type ChartType, isCancelled } from "../../core/index.ts"
import { typesOf } from "../../engines/index.ts"
import { busy } from "../busy.ts"
import { explainError } from "../capability.ts"
import type { App } from "../panel.ts"
import type { StatementResult } from "../run/run.state.ts"
import type { AppState } from "../state.ts"
import type { ChartHeader, ChartRows } from "./chart.state.ts"
import { type ChartData, chartData } from "./data.ts"

/** The most rows a chart is made of. The first ones are taken when a result has more. */
export const maxChartRows = 5000

/** What the last run gave, or null. */
export function lastResult({ run }: AppState): StatementResult | null {
  return run.results.at(-1) ?? null
}

/** Reads what the SQL text says of its chart. */
export function chartHeader({ editor, chart }: AppState): ChartHeader {
  const { text } = editor.vim.buffer
  if (chart.header === null || chart.header.text !== text) {
    const { metadata, problems } = parseSnippetHeader(text)
    const wrong = problems.find(({ key }) => key === "@chart")
    chart.header = {
      text,
      chart: metadata.chart,
      problem: wrong === undefined ? null : `Line ${wrong.line}: ${wrong.message}`,
    }
  }
  return chart.header
}

/** What the Chart tab shows. */
export type ChartView =
  /** The text gives no chart. */
  | { readonly kind: "undefined"; readonly problem: string | null }
  /** There is a chart, but nothing to draw it with. */
  | { readonly kind: "waiting"; readonly message: string; readonly failed: boolean }
  | {
      readonly kind: "chart"
      readonly type: ChartType
      readonly rows: ChartRows
      readonly data: ChartData
    }

/** Works out what the Chart tab shows. */
export function chartView(state: AppState): ChartView {
  const { chart, problem } = chartHeader(state)
  if (chart === null) {
    return { kind: "undefined", problem }
  }
  const result = lastResult(state)
  if (result === null) {
    return waiting("Run the statement to draw its chart.")
  }
  if (result.fields.length === 0) {
    return waiting("The statement returned no rows, so there is nothing to draw.")
  }
  const { loaded, failed } = state.chart
  if (failed !== null && failed.result === result.id) {
    return { kind: "waiting", message: failed.message, failed: true }
  }
  // While the statement that ran again is read, its previous chart stays.
  if (loaded === null || (loaded.result !== result.id && loaded.sql !== result.sql)) {
    return waiting("Reading the rows of the chart…")
  }
  return { kind: "chart", type: chart.type, rows: loaded, data: dataOf(state, loaded, chart) }
}

function waiting(message: string): ChartView {
  return { kind: "waiting", message, failed: false }
}

/** Turns the rows into what is drawn, once for each result and mapping. */
function dataOf(
  state: AppState,
  { result, fields, types, rows }: ChartRows,
  chart: ChartSpec,
): ChartData {
  const { type, x, y, series, decimals } = chart
  const spec = JSON.stringify([type, x, y, series, decimals])
  const { drawn } = state.chart
  if (drawn !== null && drawn.result === result && drawn.spec === spec) {
    return drawn.data
  }
  const data = chartData(fields, rows, chart, types)
  state.chart.drawn = { result, spec, data }
  return data
}

/** Starts to read the rows of the last result, unless they are there or on their way. */
export function readChartRows(app: App): void {
  const { state } = app
  const { chart } = state
  const { connection } = state.session
  const last = lastResult(state)
  if (connection === null || last === null || last.source === null) {
    return
  }
  if (chartHeader(state).chart === null) {
    return
  }
  const { id, sql, fields, source } = last
  if (chart.loaded?.result === id || chart.loading === id || chart.failed?.result === id) {
    return
  }
  chart.loading = id
  app.run(async () => {
    const isCurrent = () => lastResult(state)?.id === id
    let asked: AbortSignal | null = null
    try {
      // One more, to know whether there are others. A short result is already in memory.
      const { rows } = await busy(app, { label: "Reading the rows of the chart" }, (signal) => {
        asked = signal
        return source.fetch(0, maxChartRows + 1, { signal })
      })
      if (isCurrent()) {
        const more = source.truncated || rows.length > maxChartRows
        const types = typesOf(connection)
        chart.loaded = { result: id, sql, fields, types, rows: rows.slice(0, maxChartRows), more }
      }
    } catch (error) {
      // Rows that another result replaced meanwhile are not missed.
      if (isCurrent()) {
        // A time limit of the server looks like a cancellation, but the user did not ask for it.
        const message =
          wasAborted(asked) && isCancelled(error)
            ? "Cancelled. Run the statement again to draw its chart."
            : explainError(state, error)
        chart.failed = { result: id, message }
      }
    } finally {
      if (chart.loading === id) {
        chart.loading = null
      }
    }
  })
}

function wasAborted(signal: AbortSignal | null): boolean {
  return signal?.aborted ?? false
}

/** Forgets the rows of the chart, because some were written: the tab reads them again. */
export function forgetChartRows({ chart }: AppState): void {
  chart.loaded = null
  chart.drawn = null
  chart.failed = null
}

/** Frees the rows of a result that is gone. */
export function dropChartRows(state: AppState): void {
  const { chart } = state
  const last = lastResult(state)
  if (chart.loaded !== null && chart.loaded.result !== last?.id && chart.loaded.sql !== last?.sql) {
    chart.loaded = null
    chart.drawn = null
  }
}
