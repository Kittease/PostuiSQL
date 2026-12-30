// A report in place of the SQL and Results panels: its charts, a block that fails, its parameters,
// moving, refreshing, a cancellation, and the query of a block in the SQL panel.
import { computedField, createFakeServices } from "../../../src/core/fakes/index.ts"
import { PgError, type Report, type ReportBlock } from "../../../src/core/index.ts"
import { openUiTest } from "../../helpers/ui.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  "6 Report · Sales dashboard",
  "Parameters of Numbers",
  "Failed: relation",
  "Running the query…",
  "1 of 3 blocks failed · refreshed ",
  "Cancelled. Refresh the report",
  "5 SQL · Orders",
]

function tile(title: string, sql: string, row: number): ReportBlock {
  return {
    title,
    source: { kind: "sql", sql },
    chart: { type: "value", x: null, y: ["n"], series: null, decimals: null },
    row,
    width: 1,
  }
}

const numbers: Report = {
  scope: "repo",
  name: "numbers",
  title: "Numbers",
  refreshSeconds: 90,
  params: [{ name: "status", value: "paid" }],
  blocks: [
    tile("Orders", "select count(*) as n from orders where status = :status", 1),
    tile("Broken", "select n from ordrs", 1),
    tile("Constant", "select 1 as n", 2),
  ],
}

export async function run(): Promise<void> {
  const services = createFakeServices()
  services.config.reports.items = [...services.config.reports.items, numbers]
  const answer = { fields: [computedField("n", 20)], rows: [["7"]] }
  services.shop.respond("select count(*) as n from orders where status = $1", answer)
  services.shop.respond("select 1 as n", answer)
  const message = 'relation "ordrs" does not exist'
  services.shop.failOn("ordrs", new PgError({ severity: "ERROR", code: "42P01", message }))
  const ui = openUiTest({ columns: 120, rows: 40, services })
  await ui.settle()
  ui.press("enter")
  await ui.settle()
  const show = (step: string) => {
    console.log(step, ui.app.state.report.opened?.focused ?? -1, ui.screen())
  }
  const command = async (line: string) => {
    ui.press(":")
    ui.terminal.type(line)
    ui.press("enter")
    await ui.settle()
    show(line)
  }
  await command("report sales-dashboard")
  for (const key of ["l", "j", "h", "k"]) {
    ui.press(key)
    show(key)
  }
  await command("report numbers")
  services.connections.current?.pause()
  ui.press("enter")
  await new Promise<void>((resolve) => setTimeout(resolve, 10))
  ui.terminal.settle()
  show("running")
  services.connections.current?.resume()
  await ui.settle()
  show("done")
  ui.advance(90_000)
  await ui.settle()
  show("refreshed by itself")
  services.connections.current?.pause()
  ui.press("r")
  await new Promise<void>((resolve) => setTimeout(resolve, 10))
  ui.press("ctrl+c")
  services.connections.current?.resume()
  await ui.settle()
  show("cancelled")
  ui.press("enter")
  await ui.settle()
  show("enter")
  console.log(services.connections.current?.statements.join(" | "))
}
