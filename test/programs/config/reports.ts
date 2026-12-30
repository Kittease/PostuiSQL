// Keeps reports in files, and changes them in place.
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { writeConfigFile } from "../../../src/config/files.ts"
import { configLocations, systemEnvironment } from "../../../src/config/paths.ts"
import { createReportStore, reportRows } from "../../../src/config/reports.ts"
import type { Report, ReportBlock, Scope } from "../../../src/core/index.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = ["shown on Mondays"]

export async function run(): Promise<void> {
  const locations = configLocations(systemEnvironment())
  const { user } = locations
  const reports = createReportStore(locations)
  const dashboard = `title = "Sales" # shown on Mondays
refresh = "90s"
[params]
top = 10
[[blocks]]
title = "May"
query = 'queries/sales/2026/may.sql'
type = "bar"
x = "month"
y = "revenue"
width = 2
[[blocks]]
title = "Both"
query = "queries/a.sql"
sql = "SELECT 1"
[[blocks]]
query = "queries/gone.sql"
type = "table"
row = 0
colour = "red"
`
  const dashboardFile = join(locations.repo ?? "", "reports", "sales.toml")
  writeConfigFile(dashboardFile, dashboard, "repo")
  writeConfigFile(join(user, "reports", "wrong.toml"), "title = ", "user")
  const listedReports = await reports.list()
  console.log(JSON.stringify(listedReports))
  const [sales] = listedReports.value
  if (sales !== undefined) {
    await reports.save(sales)
    console.log(readFileSync(dashboardFile, "utf8") === dashboard)
    const added: ReportBlock = {
      title: "Été",
      source: { kind: "sql", sql: 'SELECT "é"\nFROM t' },
      chart: { type: "line", x: "d", y: ["a", "b"], series: "s", decimals: null },
      row: 1,
      width: 1,
    }
    const [first, ...others] = sales.blocks
    const blocks = [added, ...others, ...(first === undefined ? [] : [{ ...first, width: 3 }])]
    const params = [{ name: "since", value: "2026-01-01" }]
    const change = (scope: Scope, name: string, refreshSeconds = 7200): Report => {
      return { scope, name, title: "Money", refreshSeconds, params, blocks }
    }
    await reports.save(change("repo", "sales"))
    console.log(readFileSync(dashboardFile, "utf8"))
    console.log(JSON.stringify(await reports.read({ scope: "repo", name: "sales" })))
    await reports.save(change("user", "copy"))
    console.log(readFileSync(join(user, "reports", "copy.toml"), "utf8"))
    console.log(JSON.stringify(reportRows(blocks, 80)))
    await reports.rename({ scope: "user", name: "copy" }, "Copy")
    await reports.remove({ scope: "repo", name: "sales" })
    console.log(readdirSync(join(user, "reports")).sort().join())
    for (const attempt of [
      () => reports.save(change("repo", "a/b")),
      () => reports.save(change("repo", "sales", 0)),
      () => reports.save(change("user", "wrong")),
    ]) {
      try {
        await attempt()
      } catch (error) {
        console.log(error instanceof Error ? error.message : "")
      }
    }
  }
}
