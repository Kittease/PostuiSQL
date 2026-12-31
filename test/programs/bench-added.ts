// What `npm run bench` measures inside the interface, for what was added since v0.1.0. The guard has
// nothing to compare it with. The first argument is the scenario. It prints one JSON line.
//
// chart <url>    shows blocks of a report alone, each with 10,000 rows of `audit.events`
import type { Report, ReportBlock } from "../../src/core/index.ts"
import { focusPanel } from "../../src/ui/actions.ts"
import { OpenedReport } from "../../src/ui/report/report.state.ts"
import { refreshReport } from "../../src/ui/report/report.ts"
import { open, pause, type Session } from "./bench-session.ts"

/** A report whose blocks draw as many rows as a report reads, each in its own way. */
async function chart(session: Session): Promise<number[]> {
  const { app } = session
  const types = ["line", "area", "bar", "table"] as const
  const blocks = types.map((type, index): ReportBlock => {
    const sql =
      "SELECT 'e' || id / 5 AS at, id * 7919 % 1000 AS n, 'k' || id % 5 AS kind FROM audit.events ORDER BY id LIMIT 10000"
    return {
      title: type,
      source: { kind: "sql", sql },
      chart: { type, x: "at", y: ["n"], series: type === "table" ? null : "kind", decimals: null },
      row: index + 1,
      width: 1,
    }
  })
  const report: Report = {
    scope: "user",
    name: "bench",
    title: "Bench",
    refreshSeconds: null,
    params: [],
    blocks,
  }
  const opened = new OpenedReport(report, new Map())
  opened.setBlocks(
    blocks.map((block) =>
      opened.newBlock(block, block.source.kind === "sql" ? block.source.sql : null),
    ),
  )
  app.state.report.opened = opened
  focusPanel(app.state, "results")
  refreshReport(app, opened)
  await session.until("the charts", () => opened.refreshedAt !== null)
  await app.idle()
  const failed = opened.blocks.find(({ error }) => error !== null)
  if (failed !== undefined) {
    throw new Error(failed.error ?? "")
  }
  await session.press("+")
  await session.press("z")
  const times: number[] = []
  for (let round = 0; round < 50; round++) {
    // The slowest charts are drawn as often as the others.
    for (const key of ["n", "p"]) {
      times.push(await session.press(key))
      await pause(1)
    }
  }
  await session.press("3n")
  for (let round = 0; round < 50; round++) {
    times.push(await session.press("j"))
    await pause(1)
  }
  return times
}

const [scenario = "", url = ""] = process.argv.slice(2)
if (scenario !== "chart") {
  throw new Error(`There is no scenario "${scenario}".`)
}
const session = await open(url)
const times = await chart(session)
console.log(JSON.stringify({ times }))
await session.close()
