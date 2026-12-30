// Reviews and applies queued changes on a copy of the seed, through the real services.
import assert from "node:assert/strict"
import { writeFileSync } from "node:fs"
import { test } from "node:test"
import type { Connection, NewValue, OriginalValue, RelationRef, Value } from "../src/core/index.ts"
import { focusPanel, openObject } from "../src/ui/actions.ts"
import { openTable } from "../src/ui/open-table.ts"
import type { StoredRowRef } from "../src/ui/queue/model.ts"
import { createTestDatabase } from "./helpers/db.ts"
import { createTestProject, type TestInterface } from "./helpers/interface.ts"
import { timeLimit } from "./helpers/speed.ts"

const db = createTestDatabase()
const { hostname, port } = new URL(db.url())
const profile = (name: string, readOnly: boolean) =>
  `[profiles.${name}]\nhost = "${hostname}"\nport = ${port}\ndatabase = "${db.name}"\nuser = "postuisql"\nread_only = ${readOnly}\n`
const project = createTestProject(profile("a-writer", false) + profile("b-reader", true))
// The password of each role of the development server is its name.
writeFileSync(project.pgpass, `${hostname}:${port}:*:postuisql:postuisql\n`, { mode: 0o600 })

const products: RelationRef = { schema: "public", name: "products" }
const items: RelationRef = { schema: "public", name: "order_items" }

const productRows =
  "SELECT id, sku, price, price_with_tax FROM public.products WHERE id <= 5 ORDER BY id;"

const value = (text: Value): NewValue => ({ kind: "value", value: text })
const row = (relation: RelationRef, id: string): StoredRowRef => {
  const key: OriginalValue[] = [{ column: "id", value: id }]
  return { kind: "stored", relation, key }
}
const priceOf = (id: string) => db.psql(`SELECT price FROM public.products WHERE id = ${id}`)

/** The interface connected to the seed. */
async function connect(readOnly = false): Promise<TestInterface> {
  const ui = await project.open({ columns: 160, rows: 50 })
  await ui.press(...(readOnly ? ["j", "enter"] : ["enter"]))
  assert.notEqual(ui.app.state.session.connection, null)
  return ui
}

/** Runs a statement from the SQL panel, then goes to its rows. */
async function run(ui: TestInterface, sql: string): Promise<void> {
  const { state } = ui.app
  openObject(state, { kind: "query", title: "scratch" }, sql)
  focusPanel(state, "sql")
  await ui.press("enter")
  focusPanel(state, "results")
  // What the run says would hide the next message.
  await ui.press("escape")
}

/** The interface connected to the seed, with some products in the grid. */
async function openProducts(readOnly = false): Promise<TestInterface> {
  const ui = await connect(readOnly)
  await run(ui, productRows)
  return ui
}

/** Types a new value in a cell of a row in the grid, which queues it. */
async function edit(ui: TestInterface, id: string, column: string, text: string): Promise<void> {
  const { state } = ui.app
  const { grid } = state
  const index = grid?.findRow((one) => one[0] === id) ?? null
  assert.ok(grid !== null && index !== null, ui.screen())
  focusPanel(state, "results")
  grid.goToRow(index)
  grid.goToColumn(grid.columns.findIndex(({ name }) => name === column))
  await ui.press("i")
  ui.terminal.press("end")
  ui.terminal.press("ctrl+u")
  ui.terminal.type(text)
  await ui.press("enter")
  assert.equal(state.cellEditor, null, ui.screen())
}

interface Sent {
  readonly sql: string
  readonly params: readonly Value[]
}

/** Records what is sent inside the transactions of a connection. */
function spyOn(connection: Connection): Sent[] {
  const sent: Sent[] = []
  const transaction = connection.transaction.bind(connection)
  connection.transaction = (run, options) =>
    transaction((inside) => {
      const execute = inside.execute.bind(inside)
      inside.execute = (sql, params = [], request) => {
        sent.push({ sql, params })
        return execute(sql, params, request)
      }
      return run(inside)
    }, options)
  return sent
}

/** Whether the server is counting the rows of a statement. */
function counting(): boolean {
  const sql = `SELECT count(*) FROM pg_stat_activity
    WHERE datname = current_database() AND state = 'active' AND pid <> pg_backend_pid()
    AND query LIKE 'SELECT pg_catalog.count(%'`
  return db.psql(sql) !== "0"
}

/** Waits for something, without waiting for what else is running. */
async function until(ui: TestInterface, happened: () => boolean): Promise<void> {
  const end = performance.now() + 60_000
  while (!happened()) {
    assert.ok(performance.now() < end, ui.screen())
    await new Promise<void>((resolve) => setTimeout(resolve, 10))
    ui.terminal.settle()
  }
}

/** The SQL in the box of the review, as it is on the screen. */
function shownSql(ui: TestInterface): string {
  const lines = ui.terminal.screen()
  const top = lines.findIndex((line) => line.includes("─ Review "))
  const left = lines[top]?.indexOf("╭─ Review ") ?? -1
  assert.ok(left >= 0, "The review is not open.")
  const shown: string[] = []
  for (const line of lines.slice(top + 1)) {
    if (line.charAt(left) !== "│") {
      break
    }
    // After the border, a space, and the mark of the statement.
    shown.push(line.slice(left + 4, line.indexOf("│", left + 1)).trimEnd())
  }
  return shown.slice(shown.indexOf("BEGIN;")).join("\n")
}

/** What a statement looks like with its values in the place of `$1`, `$2`... */
function withValues({ sql, params }: Sent): RegExp {
  const literally = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  const parts = sql.split(/\$(\d+)/).map((part, index) => {
    if (index % 2 === 0) {
      return literally(part)
    }
    const param = params[Number(part) - 1] ?? null
    return param === null
      ? "NULL"
      : `(?:${literally(param)}|'${literally(param.replaceAll("'", "''"))}')`
  })
  return new RegExp(`^${parts.join("")};$`)
}

test("an edit, a new row and a deletion are reviewed, then written as they were shown", async (t) => {
  const ui = await openProducts()
  t.after(ui.finish)
  const { state } = ui.app
  const { connection } = state.session
  assert.ok(connection !== null)
  const sent = spyOn(connection)
  const outcome = `
    SELECT price, price_with_tax FROM public.products WHERE id = 1;
    SELECT name, price_with_tax, stock FROM public.products WHERE sku = 'NEW-1';
    SELECT count(*) FROM public.order_items`
  const before = db.psql(outcome)
  const quantity = db.psql("SELECT quantity FROM public.order_items WHERE id = 7")
  await edit(ui, "1", "price", "10.00")
  // No key adds or deletes a row yet.
  state.queue.insert(products, [
    { column: "sku", to: value("NEW-1") },
    { column: "name", to: value("L'été $1") },
    { column: "category", to: value(db.psql("SELECT category FROM public.products WHERE id = 1")) },
    { column: "price", to: value("5") },
  ])
  state.queue.delete(row(items, "7"), [{ column: "quantity", value: quantity }])

  await ui.press("g", "3", "a")
  const shown = shownSql(ui)
  assert.equal(db.psql(outcome), before)
  // What it does when psql runs it, without keeping it.
  const promised = db.psql(shown.replace(/COMMIT;$/, `${outcome}; ROLLBACK;`))

  await ui.press("enter")
  const now = db.psql(outcome)
  const [oldCount = ""] = before.split("\n").slice(-1)
  assert.deepEqual(now.split("\n"), ["10.00|12.00", "L'été $1|6.00|0", String(+oldCount - 1)])
  assert.ok(promised.endsWith(now), promised)

  const statements = shown.split("\n\n")
  assert.equal(statements.at(0), "BEGIN;")
  assert.equal(statements.at(-1), "COMMIT;")
  assert.equal(sent.length, 3)
  assert.equal(statements.length, 5)
  for (const [index, one] of sent.entries()) {
    assert.match(statements[index + 1] ?? "", withValues(one))
  }

  // The rows come from the server again, with the column it computes.
  assert.equal(state.review, null)
  assert.equal(state.queue.changes.length, 0)
  assert.match(ui.screen(), /3 changes applied\./)
  assert.match(ui.screen(), /◻ +1 .* 10\.00 +12\.00 /)
})

test("a row changed by another connection aborts everything and is named", async (t) => {
  const ui = await openProducts()
  t.after(ui.finish)
  const { state } = ui.app
  const second = priceOf("2")
  await edit(ui, "2", "price", "1.00")
  await edit(ui, "3", "price", "1.00")
  db.psql("UPDATE public.products SET price = 77 WHERE id = 3")

  // The review opens once the tables were read: a key pressed before is for the panel.
  await ui.press("g", "3", "a")
  await ui.press("enter")
  const screen = ui.screen()
  assert.match(screen, /Failed: public\.products #3 price: \S+ → 1\.00/)
  assert.match(screen, /The row of public\.products with id 3 changed since it was read \(price\)/)
  assert.match(screen, /! UPDATE public\.products/)
  assert.deepEqual([priceOf("2"), priceOf("3")], [second, "77.00"])
  assert.equal(state.queue.changes.length, 2)

  await ui.press("enter")
  assert.equal(state.review, null)
  assert.equal(state.focus, "results")
  assert.equal(state.grid?.row, 2)
  // Without the change that failed, the other one is applied.
  await ui.press("g", "3", "x", "a")
  await ui.press("enter")
  assert.deepEqual([priceOf("2"), priceOf("3")], ["1.00", "77.00"])
  assert.match(ui.screen(), /◻ +2 .* 1\.00 +1\.20 /)
  assert.match(ui.screen(), /◻ +3 .* 77\.00 +92\.40 /)
})

test("a value the server refuses is explained, and nothing is written", async (t) => {
  const ui = await openProducts()
  t.after(ui.finish)
  const { state } = ui.app
  const price = priceOf("4")
  await edit(ui, "4", "price", "-1")
  await ui.press("g", "3", "a")
  await ui.press("enter")
  assert.match(
    ui.screen(),
    /violates check constraint "products_price_check"\. Nothing was written\./,
  )
  assert.equal(priceOf("4"), price)
  assert.equal(state.queue.changes.length, 1)
})

test("a read-only profile refuses the review", async (t) => {
  const ui = await openProducts(true)
  t.after(ui.finish)
  const { state } = ui.app
  state.queue.delete(row(products, "5"))
  await ui.press("g", "3", "a")
  assert.equal(state.review, null)
  assert.match(ui.screen(), /This profile is read-only\./)
})

test("a change of an opened table is marked, applied, and shown with its new values", async (t) => {
  const ui = await connect()
  t.after(ui.finish)
  const { state } = ui.app
  ui.app.run(async () => openTable(ui.app, products))
  await ui.settle()
  await edit(ui, "6", "price", "20")
  assert.match(ui.screen(), /~ ◻ +6 /)
  // The list leads back to the row.
  await ui.press("G")
  await ui.press("g", "3", "enter")
  const { grid } = state
  assert.ok(grid !== null)
  assert.equal(grid.rowAt(grid.row)?.[0], "6")
  await ui.press("g", "3", "a")
  await ui.press("enter")
  assert.equal(state.grid?.rowCount, Number(db.psql("SELECT count(*) FROM public.products")))
  const shown = grid.columns.map(({ name }) => name)
  const index = grid.findRow((one) => one[0] === "6")
  assert.ok(index !== null)
  const now = grid.rowAt(index) ?? []
  assert.equal(now[shown.indexOf("price")], "20.00")
  assert.equal(now[shown.indexOf("price_with_tax")], "24.00")
})

test("the rows of a statement that wrote are updated without running it again", async (t) => {
  const ui = await connect()
  t.after(ui.finish)
  const { state } = ui.app
  await run(
    ui,
    "UPDATE public.products SET stock = stock + 1 WHERE id = 7 RETURNING id, price, price_with_tax",
  )
  const stock = db.psql("SELECT stock FROM public.products WHERE id = 7")
  await edit(ui, "7", "price", "30")
  await ui.press("g", "3", "a")
  await ui.press("enter")
  assert.match(ui.screen(), /1 change applied\./)
  assert.deepEqual(state.grid?.rowAt(0), ["7", "30.00", "36.00"])
  assert.equal(db.psql("SELECT stock FROM public.products WHERE id = 7"), stock)
})

for (const { reason, keys, id } of [
  { reason: "that nobody asked for", keys: [], id: "8" },
  { reason: "that G started", keys: ["G"], id: "9" },
]) {
  test(`applying does not wait for the count ${reason}`, async (t) => {
    const ui = await connect()
    t.after(ui.finish)
    const { state } = ui.app
    // Counting it takes more than ten seconds.
    await run(ui, "SELECT id, pg_sleep(CASE WHEN id > 400 THEN 0.01 ELSE 0 END) FROM audit.events")
    state.queue.update(row(products, id), {
      column: "price",
      from: priceOf(id),
      to: value("40"),
    })
    for (const key of [...keys, "g", "3", "a"]) {
      ui.terminal.press(key)
    }
    await until(ui, () => state.review !== null)
    await until(ui, counting)
    const start = performance.now()
    ui.terminal.press("enter")
    await until(ui, () => state.review === null)
    const time = performance.now() - start
    assert.equal(priceOf(id), "40.00")
    assert.ok(time < timeLimit(5000), `It took ${time} ms.`)
  })
}
