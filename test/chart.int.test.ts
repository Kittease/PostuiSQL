// Draws the chart of the sample snippet of the seed, through the real services: the file, the server
// and the interface.
import assert from "node:assert/strict"
import { cpSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { beforeEach, test } from "node:test"
import { fileURLToPath } from "node:url"
import { openSnippet } from "../src/ui/open-snippet.ts"
import { createTestDatabase } from "./helpers/db.ts"
import { createTestProject, type TestInterface } from "./helpers/interface.ts"

const db = createTestDatabase()
const { hostname, port } = new URL(db.url())
const project = createTestProject(
  `[profiles.shop]\nhost = "${hostname}"\nport = ${port}\ndatabase = "${db.name}"\nuser = "postuisql"\n`,
)
// The password of each role of the development server is its name.
writeFileSync(project.pgpass, `${hostname}:${port}:*:postuisql:postuisql\n`, { mode: 0o600 })

const samples = fileURLToPath(new URL("../seed/.postuisql/queries", import.meta.url))
const queries = join(dirname(project.profiles), "queries")
const file = join(queries, "revenue-by-month.sql")
beforeEach(() => cpSync(samples, queries, { recursive: true }))

/** The interface connected to the seed, where the sample snippet was just opened. */
async function openSample(size?: { columns: number; rows: number }): Promise<TestInterface> {
  const ui = await project.open(size)
  await ui.press("enter")
  const { value, problems } = await ui.app.services.config.snippets.list()
  assert.deepEqual(problems, [])
  const sample = value.find(({ name }) => name === "revenue-by-month")
  assert.ok(sample)
  ui.app.run(async () => openSnippet(ui.app, sample))
  await ui.settle()
  await ui.settle()
  return ui
}

/** What the chart draws: its labels, and the numbers of its first series. */
function drawn({ app }: TestInterface) {
  const data = app.state.chart.drawn?.data
  return { labels: data?.categories, numbers: data?.series.at(0)?.values }
}

/** The same, as psql reads it. */
function expected() {
  const rows = db.psql("select month, revenue from v_monthly_revenue order by month").split("\n")
  return {
    labels: rows.map((row) => row.split("|")[0]),
    numbers: rows.map((row) => Number(row.split("|")[1])),
  }
}

for (const size of [
  { columns: 80, rows: 24 },
  { columns: 160, rows: 50 },
]) {
  test(`the sample snippet shows its chart once opened, at ${size.columns}x${size.rows}`, async (t) => {
    const ui = await openSample(size)
    t.after(ui.finish)
    assert.match(ui.screen(), /bar · 12 rows/)
    assert.match(ui.screen(), /█/)
    assert.deepEqual(drawn(ui), expected())
  })
}

test("another type in the form changes the tab and the file", async (t) => {
  const ui = await openSample()
  t.after(ui.finish)
  const before = readFileSync(file, "utf8")
  await ui.press("c", "l", "l", "l", "enter")
  assert.match(ui.screen(), /line · 12 rows/)
  assert.match(ui.screen(), /[⠁-⣿]/)
  assert.equal(readFileSync(file, "utf8"), before.replace("@chart bar", "@chart line"))
})

test("a y column that is not numeric is refused, and nothing is written", async (t) => {
  const ui = await openSample()
  t.after(ui.finish)
  const before = readFileSync(file, "utf8")
  await ui.press("c", "tab", "tab", "ctrl+u")
  ui.terminal.type("month")
  await ui.press("enter")
  assert.match(ui.screen(), /month does not hold numbers\./)
  assert.equal(readFileSync(file, "utf8"), before)
})

test("running the query again redraws the chart with what changed on the server", async (t) => {
  const ui = await openSample()
  t.after(ui.finish)
  const before = expected()
  assert.deepEqual(drawn(ui), before)
  db.psql("update orders set total = total * 2 where status = 'paid'")
  assert.notDeepEqual(expected(), before)
  await ui.press("R")
  await ui.settle()
  assert.match(ui.screen(), /bar · 12 rows/)
  assert.deepEqual(drawn(ui), expected())
})
