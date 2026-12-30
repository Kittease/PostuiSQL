// Runs `postuisql snippets` and `postuisql reports` on a copy of the seed, with files in both
// scopes. `test/cli.int.test.ts` compares the native executable with Node.
import assert from "node:assert/strict"
import { mkdirSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { describe, test } from "node:test"
import { createConfigService } from "../src/config/service.ts"
import { sampleReports, sampleSnippets } from "../src/core/fakes/index.ts"
import { cliProfile, createCliProject } from "./helpers/cli.ts"
import { createTestDatabase } from "./helpers/db.ts"

const db = createTestDatabase()
const cli = createCliProject(
  cliProfile("seed", { url: db.url(), user: "postuisql", readOnly: false }),
)
const repo = cli.cwd
const user = join(cli.directory, "home", ".postuisql")
const config = createConfigService({ repo, user })
for (const snippet of sampleSnippets) {
  await config.snippets.save(snippet)
}
for (const report of sampleReports) {
  await config.reports.save(report)
}

function write(directory: string, path: string, text: string): void {
  const file = join(directory, path)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, text)
}

const sales = `-- @title Sales since
-- @param since date = 2100-01-01
-- @param least numeric = 0
-- @chart bar x=status y=orders
SELECT status, count(*) AS orders
FROM public.orders
WHERE created_at >= :since::date AND total >= :least
GROUP BY 1
ORDER BY 1;
`
write(repo, "queries/sales/since.sql", sales)
write(user, "queries/sales/since.sql", "SELECT 'the one of the user' AS n")
write(user, "queries/wipe.sql", "DELETE FROM public.orders")

function run(args: readonly string[]) {
  return cli.run(args, { PGPASSWORD: "postuisql" })
}

function json(args: readonly string[], status = 0) {
  const result = run([...args, "--format=json"])
  assert.equal(result.status, status, result.stderr)
  return { rows: JSON.parse(result.stdout), stderr: result.stderr }
}

describe("snippets", () => {
  test("list gives the scope, path, title, parameters and chart line of both scopes", () => {
    const { rows, stderr } = json(["snippets", "list"])
    assert.equal(stderr, "")
    assert.deepEqual(
      rows.map((row: { scope: string; name: string }) => [row.scope, row.name]),
      [
        ["repo", "pending-orders"],
        ["repo", "revenue-by-month"],
        ["repo", "sales/since"],
        ["user", "scratch"],
        ["user", "wipe"],
      ],
    )
    assert.deepEqual(rows[2], {
      name: "sales/since",
      scope: "repo",
      path: join(repo, "queries", "sales", "since.sql"),
      title: "Sales since",
      description: null,
      parameters: [
        { name: "since", type: "date", default: "2100-01-01" },
        { name: "least", type: "numeric", default: "0" },
      ],
      chart: "bar x=status y=orders",
    })
  })

  test("show and run take the copy of the repository", () => {
    assert.equal(json(["snippets", "show", "sales/since"]).rows[0].sql, sales)
    assert.deepEqual(json(["snippets", "run", "sales/since", "--profile=seed"]).rows, [])
  })

  test("run binds --param before the defaults of the file", () => {
    const args = ["snippets", "run", "sales/since", "--profile", "seed"]
    const { rows } = json([...args, "--param", "since=2000-01-01"])
    const total = rows.reduce((sum: number, row: { orders: number }) => sum + row.orders, 0)
    assert.equal(String(total), db.psql("SELECT count(*) FROM orders WHERE total >= 0"))
    const wrong = run([...args, "--param=since=soon"])
    assert.equal(wrong.status, 2)
    assert.match(wrong.stderr, /^error: --param since: "soon"/)
  })

  test("run refuses to write", () => {
    const before = db.psql("SELECT count(*) FROM orders")
    const { status, stdout, stderr } = run(["snippets", "run", "wipe", "--profile=seed"])
    assert.deepEqual([status, stdout], [4, ""])
    assert.match(stderr, /snippets run can only read/)
    assert.equal(db.psql("SELECT count(*) FROM orders"), before)
  })
})

describe("reports", () => {
  test("run gives the rows of each block of the sample report", () => {
    const { rows, stderr } = json(["reports", "run", "sales-dashboard", "--profile=seed"])
    assert.deepEqual(
      rows.map((block: { title: string; error: null }) => [block.title, block.error]),
      sampleReports[0]?.blocks.map((block) => [block.title, null]),
    )
    const [month, pending, revenue, days] = rows
    assert.deepEqual(Object.keys(month.rows[0]), ["revenue", "previous"])
    const count = db.psql("SELECT count(*) FROM orders WHERE status = 'pending'")
    assert.equal(String(pending.rows.length), count)
    assert.deepEqual(Object.keys(revenue.rows[0]), ["month", "orders", "revenue"])
    assert.ok(days.rows.length > 0)
    assert.match(stderr, /^Block 1 \(Revenue this month\): 1 row in \d+ ms\n/)
  })

  test("run marks a block that fails and still runs the others", () => {
    write(
      repo,
      "reports/broken.toml",
      `title = "Broken"
[params]
since = "2000-01-01"
[[blocks]]
title = "Bad"
sql = "SELECT 1,\\n  nope"
type = "table"
[[blocks]]
title = "Late"
sql = "SELECT 6 / (3 - n) AS q FROM generate_series(1, 3) AS n"
type = "table"
[[blocks]]
title = "Hidden write"
sql = "SELECT nextval('orders_id_seq')"
type = "table"
[[blocks]]
title = "Gone"
query = "queries/gone.sql"
type = "table"
[[blocks]]
title = "Wrong type"
sql = "SELECT 1"
type = "pie"
[[blocks]]
title = "Good"
query = "queries/sales/since.sql"
type = "bar"
x = "status"
y = "orders"
`,
    )
    const { rows, stderr } = json(["reports", "run", "broken", "--profile=seed"], 1)
    assert.deepEqual(
      rows.map((block: { title: string }) => block.title),
      ["Bad", "Late", "Hidden write", "Gone", "Good"],
    )
    const [bad, late, hidden, gone, good] = rows
    assert.match(bad.error, /^column "nope" does not exist\ncode: 42703\nposition: 13 \(line 2, /)
    assert.match(late.error, /^division by zero\ncode: 22012/)
    assert.match(hidden.error, /read-only transaction\), and a report can only read\.$/)
    assert.match(gone.error, /no usable snippet "gone"/)
    // The value of the report comes before the default of the snippet, which finds no row.
    assert.ok(good.error === null && good.rows.length > 1)
    assert.match(stderr, /^warning: .*"pie", which is not known.*The block is left out\.$/m)
    assert.match(stderr, /\nerror: 4 of 5 blocks failed: Block 1 \(Bad\), .*Block 4 \(Gone\)\.\n$/)

    const table = run(["reports", "run", "broken", "--profile=seed"])
    assert.equal(table.status, 1)
    assert.match(table.stdout, /^Block 1 \(Bad\):\nerror: column "nope" does not exist\n\nBlock 2/)
    assert.match(table.stdout, /\n\nBlock 5 \(Good\):\nstatus +orders\n/)
  })

  test("list and show take the copy of the repository", () => {
    write(repo, "reports/twice.toml", 'title = "Shared"\n')
    write(user, "reports/twice.toml", 'title = "Mine"\n')
    const listed = json(["reports", "list"]).rows
    const twice = listed.filter((row: { name: string }) => row.name === "twice")
    assert.deepEqual(
      twice.map((row: { title: string }) => row.title),
      ["Shared"],
    )
    assert.equal(json(["reports", "show", "twice"]).rows[0].title, "Shared")
  })
})
