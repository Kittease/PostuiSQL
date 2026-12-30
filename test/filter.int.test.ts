// Filters and sorts the rows of the seed from the grid, through the real services.
import assert from "node:assert/strict"
import { writeFileSync } from "node:fs"
import { test } from "node:test"
import { focusPanel, openObject } from "../src/ui/actions.ts"
import { openTable } from "../src/ui/open-table.ts"
import { createTestDatabase } from "./helpers/db.ts"
import { createTestProject, type TestInterface } from "./helpers/interface.ts"

const db = createTestDatabase()
const { hostname, port } = new URL(db.url())
const project = createTestProject(
  `[profiles.seed]\nhost = "${hostname}"\nport = ${port}\ndatabase = "${db.name}"\nuser = "postuisql"\n`,
)
// The password of each role of the development server is its name.
writeFileSync(project.pgpass, `${hostname}:${port}:*:postuisql:postuisql\n`, { mode: 0o600 })

/** The interface connected to the seed. */
async function connect(): Promise<TestInterface> {
  const ui = await project.open({ columns: 160, rows: 50 })
  await ui.press("enter")
  assert.notEqual(ui.app.state.profile, null)
  return ui
}

/** Presses keys, then waits for the rows too: drawing the first ones can ask for them again. */
async function press(ui: TestInterface, ...keys: string[]): Promise<void> {
  await ui.press(...keys)
  while (ui.app.busy()) {
    await ui.settle()
  }
}

async function open(ui: TestInterface, name: string): Promise<void> {
  ui.app.run(async () => openTable(ui.app, { schema: "public", name }))
  await ui.settle()
}

/** Runs a statement from the SQL panel, then goes to the results. */
async function run(ui: TestInterface, sql: string): Promise<void> {
  const { state } = ui.app
  openObject(state, { kind: "query", title: "scratch" }, sql)
  focusPanel(state, "sql")
  await ui.press("enter")
  focusPanel(state, "results")
  await ui.settle()
}

const sqlOf = (ui: TestInterface) => ui.app.state.editor.vim.buffer.text

function gridOf(ui: TestInterface) {
  const { grid } = ui.app.state
  assert.ok(grid, ui.screen())
  return grid
}

/** Moves the cursor to a column by its name, and to the first loaded row with that value. */
function goTo(ui: TestInterface, name: string, value?: string): void {
  const grid = gridOf(ui)
  const column = grid.columns.findIndex((one) => one.name === name)
  assert.ok(column >= 0, name)
  grid.goToColumn(column)
  if (value !== undefined) {
    const row = grid.findRow((one) => one[column] === value)
    assert.notEqual(row, null, value)
    grid.goToRow(row ?? 0)
  }
}

/** The first values of a column on the screen. */
function firstValues(ui: TestInterface, name: string, count: number): (string | null)[] {
  const grid = gridOf(ui)
  const column = grid.columns.findIndex((one) => one.name === name)
  return Array.from({ length: count }, (_, row) => grid.rowAt(row)?.[column] ?? null)
}

test("f on a paid order, then s twice on the total, then X", async (t) => {
  const ui = await connect()
  t.after(ui.finish)
  await open(ui, "orders")
  const opened = sqlOf(ui)
  assert.equal(opened, "SELECT * FROM public.orders;")
  goTo(ui, "status", "paid")
  await press(ui, "f")
  goTo(ui, "total")
  await press(ui, "s")
  await press(ui, "s")
  const filtered = "SELECT * FROM public.orders\nWHERE status = 'paid'\nORDER BY total DESC;"
  assert.equal(sqlOf(ui), filtered)
  assert.deepEqual(ui.app.state.notifications, [])
  assert.match(ui.screen(), /│ {2}status = 'paid' {3}total ▼ /)
  assert.deepEqual(firstValues(ui, "status", 20), Array(20).fill("paid"))
  const expected = db
    .psql("select total from orders where status = 'paid' order by total desc limit 20")
    .split("\n")
  assert.deepEqual(firstValues(ui, "total", 20), expected)
  await press(ui, "G")
  assert.equal(
    String(gridOf(ui).rowCount),
    db.psql("select count(*) from orders where status = 'paid'"),
  )

  await press(ui, "X")
  assert.equal(sqlOf(ui), opened)
  await press(ui, "G")
  assert.equal(String(gridOf(ui).rowCount), db.psql("select count(*) from orders"))

  // Undo gives the filters back, one change at a time.
  focusPanel(ui.app.state, "sql")
  await press(ui, "u")
  assert.equal(sqlOf(ui), filtered)
  await press(ui, "u")
  assert.equal(sqlOf(ui), "SELECT * FROM public.orders\nWHERE status = 'paid'\nORDER BY total;")
})

test("a query with GROUP BY is wrapped, and still runs", async (t) => {
  const ui = await connect()
  t.after(ui.finish)
  const sql =
    "select status, count(*) as orders\nfrom public.orders -- all of them\ngroup by status;"
  await run(ui, sql)
  goTo(ui, "orders")
  await press(ui, "s")
  await press(ui, "s")
  const counts = db.psql(
    "select count(*) from orders group by status order by count(*) desc, status",
  )
  assert.deepEqual(firstValues(ui, "orders", 5), counts.split("\n").slice(0, 5))
  goTo(ui, "status", "paid")
  await press(ui, "f")
  assert.equal(
    sqlOf(ui),
    `SELECT * FROM (\n${sql.slice(0, -1)}\n) AS q\nWHERE status = 'paid'\nORDER BY orders DESC;`,
  )
  assert.deepEqual(ui.app.state.notifications, [])
  assert.equal(gridOf(ui).rowCount, 1)
  await press(ui, "X")
  assert.equal(sqlOf(ui), sql)
})

test("f finds the row of every value of the type samples", async (t) => {
  const ui = await connect()
  t.after(ui.finish)
  await open(ui, "type_samples")
  const names = gridOf(ui).columns.map(({ name }) => name)
  for (const id of ["1", "2"]) {
    for (const name of names) {
      goTo(ui, "id", id)
      goTo(ui, name)
      await press(ui, "f")
      assert.deepEqual(ui.app.state.notifications, [], `${name}: ${sqlOf(ui)}`)
      assert.notEqual(
        gridOf(ui).findRow((row) => row[0] === id),
        null,
        `${name}: ${sqlOf(ui)}`,
      )
      await press(ui, "X")
      assert.equal(sqlOf(ui), "SELECT * FROM public.type_samples;")
    }
  }
})

test("f, s and :where on names that need quotes", async (t) => {
  const ui = await connect()
  t.after(ui.finish)
  await open(ui, "Odd Names")
  const { columns } = gridOf(ui)
  for (const { name } of columns) {
    goTo(ui, name)
    await press(ui, "f")
    await press(ui, "s")
    assert.deepEqual(ui.app.state.notifications, [], sqlOf(ui))
    assert.ok((gridOf(ui).rowCount ?? 0) >= 1, sqlOf(ui))
    await press(ui, "X")
  }
  ui.terminal.press(":")
  ui.terminal.type('where "Id" = 1 or "with space" is null')
  await press(ui, "enter")
  assert.deepEqual(ui.app.state.notifications, [])
  assert.equal(
    String(gridOf(ui).rowCount),
    db.psql('select count(*) from "Odd Names" where "Id" = 1 or "with space" is null'),
  )
})

test("the types that are compared as text have no equality or no order", () => {
  // Those of `unorderedTypes`, without their arrays.
  const types = "json xml jsonpath refcursor point path box polygon circle".split(" ")
  const list = types.map((type) => `'${type}'::regtype`).join(", ")
  assert.equal(
    db.psql(
      `select count(*) from pg_opclass c join pg_am a on a.oid = c.opcmethod where a.amname = 'btree' and c.opcintype in (${list})`,
    ),
    "0",
  )
})
