// One block of a report shown alone: each kind of chart, a table that is scrolled further than the
// rows prepared for it, a query that fails, a refresh, the panel zoom and the mouse.
import { computedField, createFakeServices } from "../../../src/core/fakes/index.ts"
import { type ChartSpec, PgError, type Report, type ReportBlock } from "../../../src/core/index.ts"
import { openUiTest } from "../../helpers/ui.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  "6 Report · Total ─",
  "6 Report · Orders ─",
  "block 2 of 6 · refreshed ",
  "rows 983-1,000 of 1,000 · columns ",
  "999.25",
  "6 Report · Orders (running)",
  "Failed: column",
  "Esc all blocks",
  "6 Report · Zoom ─",
]

function blockOf(title: string, type: ChartSpec["type"], sql: string, row: number): ReportBlock {
  const isChart = type !== "value" && type !== "table"
  return {
    title,
    source: { kind: "sql", sql },
    chart: {
      type,
      x: isChart ? "month" : null,
      y: type === "table" ? [] : ["n"],
      series: type === "stacked-bar" ? "kind" : null,
      decimals: null,
    },
    row,
    width: 1,
  }
}

const report: Report = {
  scope: "repo",
  name: "zoom",
  title: "Zoom",
  refreshSeconds: null,
  params: [],
  blocks: [
    blockOf("Orders", "table", "select orders", 2),
    blockOf("Total", "value", "select total", 1),
    blockOf("Bars", "bar", "select months", 2),
    blockOf("Area", "area", "select months", 3),
    blockOf("Stacked", "stacked-bar", "select months", 3),
    blockOf("Broken", "line", "select nope", 4),
  ],
}

export async function run(): Promise<void> {
  const services = createFakeServices()
  services.config.reports.items = [report]
  const { shop } = services
  shop.respond("select total", { fields: [computedField("n", 23)], rows: [["1234"]] })
  shop.respond("select months", {
    fields: [computedField("month", 25), computedField("kind", 25), computedField("n", 23)],
    rows: Array.from({ length: 24 }, (_, index) => [
      `M${Math.floor(index / 2)}`,
      index % 2 === 0 ? "new" : "old",
      String(((index * 7) % 11) + 1),
    ]),
  })
  const names = Array.from({ length: 12 }, (_, index) => `column_${index + 1}`)
  shop.respond("select orders", {
    fields: [computedField("id", 1700), ...names.map((name) => computedField(name, 25))],
    rows: Array.from({ length: 1000 }, (_, row) => [
      row < 900 ? String(row + 1) : `${row + 1}.25`,
      ...names.map((_name, column) => (column === 1 ? null : `r${row + 1}c${column + 1}`)),
    ]),
  })
  const message = 'column "nope" does not exist'
  shop.failOn("nope", new PgError({ severity: "ERROR", code: "42703", message }))
  const ui = openUiTest({ columns: 80, rows: 24, services })
  await ui.settle()
  ui.press("enter")
  await ui.settle()
  const show = (step: string) => {
    const opened = ui.app.state.report.opened
    console.log(step, opened?.focused ?? -1, opened?.zoom === null, ui.screen())
  }
  const keys = (...all: readonly string[]) => {
    for (const key of all) {
      ui.press(key)
      show(key)
    }
  }
  ui.press(":")
  ui.terminal.type("report zoom")
  ui.press("enter")
  await ui.settle()
  ui.update(({ report: { opened } }) => {
    if (opened !== null) {
      opened.focused = 1
    }
  })
  keys("z", "j", "n", "j", "ctrl+d", "l", "G", "$", "k", "h", "0")
  services.connections.current?.pause()
  ui.press("r")
  await new Promise<void>((resolve) => setTimeout(resolve, 10))
  ui.terminal.settle()
  show("running")
  services.connections.current?.resume()
  await ui.settle()
  show("done")
  keys("n", "n", "n", "+", "n", "p", "+", "9", "p", "n", "escape")
  const at = ui.terminal.find("Orders")
  if (at !== null) {
    for (const step of ["click", "double click"]) {
      ui.terminal.click(at.x, at.y + 2)
      show(step)
    }
    ui.terminal.wheel(at.x, at.y + 2, "down")
    show("wheel")
  }
  keys("z", "escape")
}
