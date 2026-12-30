// Follows the foreign keys of the seed with the keys of the grid, through the real services.
import assert from "node:assert/strict"
import { writeFileSync } from "node:fs"
import { test } from "node:test"
import type { RelationRef } from "../src/core/index.ts"
import { focusPanel, openObject } from "../src/ui/actions.ts"
import { bufferTitles } from "../src/ui/buffers/titles.ts"
import { openedDialog } from "../src/ui/components/dialog.ts"
import { openTable } from "../src/ui/open-table.ts"
import { createTestDatabase } from "./helpers/db.ts"
import { createTestProject, type TestInterface } from "./helpers/interface.ts"

const db = createTestDatabase()
db.psql(`
  CREATE TABLE "Odd Refs" (id int PRIMARY KEY, "The Odd" int REFERENCES "Odd Names" ("Id"));
  INSERT INTO "Odd Refs" SELECT 1, min("Id") FROM "Odd Names";
  CREATE TABLE prices (amount numeric(10, 2) PRIMARY KEY);
  CREATE TABLE offers (id int PRIMARY KEY, amount int REFERENCES prices);
  INSERT INTO prices VALUES (5), (6);
  INSERT INTO offers VALUES (1, 5), (2, 6), (3, 5), (4, NULL)`)
const { hostname, port } = new URL(db.url())
const project = createTestProject(
  `[profiles.seed]\nhost = "${hostname}"\nport = ${port}\ndatabase = "${db.name}"\nuser = "postuisql"\n`,
)
// The password of each role of the development server is its name.
writeFileSync(project.pgpass, `${hostname}:${port}:*:postuisql:postuisql\n`, { mode: 0o600 })

/** Waits until nothing runs, the rows that drawing asks for included. */
async function settle(ui: TestInterface): Promise<void> {
  do {
    await ui.settle()
  } while (ui.app.busy())
}

async function press(ui: TestInterface, ...keys: string[]): Promise<void> {
  for (const key of keys) {
    await ui.press(key)
    await settle(ui)
  }
}

async function show(ui: TestInterface, name: string): Promise<void> {
  const relation: RelationRef = { schema: "public", name }
  ui.app.run(async () => openTable(ui.app, relation))
  await settle(ui)
}

/** The interface connected to the seed, with the rows of a table. */
async function open(name: string): Promise<TestInterface> {
  const ui = await project.open({ columns: 160, rows: 50 })
  await press(ui, "enter")
  await show(ui, name)
  return ui
}

const sqlOf = (ui: TestInterface) => ui.app.state.editor.vim.buffer.text
const lastMessage = (ui: TestInterface) => ui.app.state.notifications.at(-1)?.message ?? ""

/** The row under the cursor, as psql writes it, without the values that hold a separator. */
function current(ui: TestInterface, columns: number): string {
  const { grid } = ui.app.state
  const row = grid?.rowAt(grid.row) ?? []
  return row
    .slice(0, columns)
    .map((value) => value ?? "")
    .join("|")
}

function choices(ui: TestInterface): string[] {
  const dialog = openedDialog(ui.app.state)
  return dialog?.kind === "select" ? dialog.list.items.map(({ label }) => label) : []
}

test("goes from an order to its customer and back, then to the orders of that customer", async (t) => {
  const ui = await open("orders")
  t.after(ui.finish)
  // Far enough for the row not to be in the first window.
  await press(ui, "1", "2", "3", "4", "5", "G", "l")
  const order = current(ui, 3)
  const [, customer] = order.split("|")
  assert.equal(ui.app.state.grid?.fields[1]?.name, "customer_id")
  await press(ui, "g", "d")
  assert.equal(sqlOf(ui), `SELECT * FROM public.customers\nWHERE id = ${customer};`)
  assert.equal(ui.app.state.grid?.rowCount, 1)
  const found = db.psql(`select id, external_id, email from customers where id = ${customer}`)
  assert.equal(current(ui, 3), found)
  await press(ui, "ctrl+o")
  const { grid } = ui.app.state
  assert.deepEqual([grid?.row, grid?.column, current(ui, 3)], [12_344, 1, order])
  await press(ui, "ctrl+i")
  assert.equal(current(ui, 3), found)

  await press(ui, "g", "r")
  const count = db.psql(`select count(*) from orders where customer_id = ${customer}`)
  assert.deepEqual(choices(ui), [`orders · customer_id · ${count} rows`])
  await press(ui, "enter")
  assert.equal(sqlOf(ui), `SELECT * FROM public.orders\nWHERE customer_id = ${customer};`)
  assert.equal(String(ui.app.state.grid?.rowCount), count)
  assert.deepEqual(bufferTitles(ui.app.state), ["orders [+]", "customers [+]"])

  // The rows that the orders of the customer replaced are read again.
  await press(ui, "2", "ctrl+o")
  const back = ui.app.state.grid
  assert.deepEqual([back?.row, back?.column, current(ui, 3)], [12_344, 1, order])
  assert.equal(sqlOf(ui), "SELECT * FROM public.orders;")
  assert.deepEqual(ui.app.state.notifications, [])
})

test("a composite foreign key is followed with every column, both ways", async (t) => {
  const ui = await open("order_line_returns")
  t.after(ui.finish)
  await press(ui, "3", "j", "2", "l")
  const [, order, line] = current(ui, 3).split("|")
  await press(ui, "g", "d")
  const where = `WHERE order_id = ${order}\n  AND line_number = ${line}`
  assert.equal(sqlOf(ui), `SELECT * FROM public.order_lines\n${where};`)
  assert.equal(ui.app.state.grid?.rowCount, 1)
  assert.equal(current(ui, 2), `${order}|${line}`)
  await press(ui, "g", "r")
  assert.deepEqual(choices(ui), ["order_line_returns · order_id, line_number · 1 row"])
  await press(ui, "enter")
  assert.equal(sqlOf(ui), `SELECT * FROM public.order_line_returns\n${where};`)
  assert.equal(current(ui, 3).split("|").slice(1).join("|"), `${order}|${line}`)
})

test("an order lists each table that references it", async (t) => {
  const ui = await open("orders")
  t.after(ui.finish)
  const [id] = current(ui, 1).split("|")
  await press(ui, "g", "r")
  const expected = ["order_items", "order_lines"].map((name) => {
    const count = db.psql(`select count(*) from ${name} where order_id = ${id}`)
    return `${name} · order_id · ${count} row${count === "1" ? "" : "s"}`
  })
  assert.deepEqual([...choices(ui)].sort(), expected)
})

test("a NULL foreign key has nothing to follow", async (t) => {
  const ui = await open("offers")
  t.after(ui.finish)
  await press(ui, "G", "l", "g", "d")
  assert.equal(lastMessage(ui), "amount is NULL here, so there is nothing to follow.")
  assert.equal(sqlOf(ui), "SELECT * FROM public.offers;")
})

test("the columns of a key can have two types, and names to quote", async (t) => {
  const ui = await open("prices")
  t.after(ui.finish)
  await press(ui, "g", "r")
  assert.deepEqual(choices(ui), ["offers · amount · 2 rows"])
  await press(ui, "enter")
  assert.equal(ui.app.state.grid?.rowCount, 2)
  await press(ui, "l", "g", "d")
  assert.equal(current(ui, 1), "5.00")
  await show(ui, "Odd Refs")
  await press(ui, "l", "g", "d")
  assert.match(sqlOf(ui), /^SELECT \* FROM public\."Odd Names"\nWHERE "Id" = /)
  assert.equal(ui.app.state.grid?.rowCount, 1)
})

test("a join is followed from the table of the column under the cursor", async (t) => {
  const ui = await open("customers")
  t.after(ui.finish)
  const sql =
    "select c.name, c.id, o.id as order_id, o.customer_id as buyer from orders o join customers c on c.id = o.customer_id order by o.id limit 5"
  openObject(ui.app.state, { kind: "query", title: "scratch" }, sql)
  focusPanel(ui.app.state, "sql")
  await press(ui, "enter")
  focusPanel(ui.app.state, "results")
  const [, customer, order] = current(ui, 4).split("|")
  await press(ui, "g", "r")
  assert.match(choices(ui)[0] ?? "", /^orders · customer_id · /)
  await press(ui, "escape", "2", "l", "g", "r")
  assert.deepEqual(
    choices(ui).map((label) => label.split(" · ")[0]),
    ["order_items", "order_lines"],
  )
  await press(ui, "enter")
  assert.match(sqlOf(ui), new RegExp(`WHERE order_id = ${order};$`))
  await press(ui, "ctrl+o", "$", "g", "d")
  assert.equal(sqlOf(ui), `SELECT * FROM public.customers\nWHERE id = ${customer};`)
})

test("a transaction of the user stays open and usable", async (t) => {
  const ui = await open("customers")
  t.after(ui.finish)
  const { connection } = ui.app.state.session
  await connection?.query("begin")
  await press(ui, "g", "r")
  assert.deepEqual(choices(ui), ["orders · customer_id · not counted"])
  await press(ui, "enter")
  assert.equal(connection?.transactionState, "in-transaction")
  assert.match(sqlOf(ui), /^SELECT \* FROM public\.orders\nWHERE customer_id = /)
  await connection?.query("rollback")
})
