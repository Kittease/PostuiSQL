// Adds, copies and deletes rows of a copy of the seed in the grid, through the real services.
import assert from "node:assert/strict"
import { writeFileSync } from "node:fs"
import { describe, test } from "node:test"
import type { Change } from "../src/core/index.ts"
import { focusPanel, openObject } from "../src/ui/actions.ts"
import { createTestDatabase } from "./helpers/db.ts"
import { createTestProject, type TestInterface } from "./helpers/interface.ts"

const db = createTestDatabase()
const { hostname, port } = new URL(db.url())
const profile = (name: string, readOnly: boolean) =>
  `[profiles.${name}]\nhost = "${hostname}"\nport = ${port}\ndatabase = "${db.name}"\nuser = "postuisql"\nread_only = ${readOnly}\n`
const project = createTestProject(profile("a-writer", false) + profile("b-reader", true))
// The password of each role of the development server is its name.
writeFileSync(project.pgpass, `${hostname}:${port}:*:postuisql:postuisql\n`, { mode: 0o600 })

/** Runs a statement from the SQL panel, then goes to its rows. */
async function run(ui: TestInterface, sql: string): Promise<void> {
  const { state } = ui.app
  openObject(state, { kind: "query", title: "scratch" }, sql)
  focusPanel(state, "sql")
  await ui.press("enter")
  focusPanel(state, "results")
  state.notifications = []
}

/** The interface on the rows of a statement. */
async function openRows(sql: string, readOnly = false): Promise<TestInterface> {
  const ui = await project.open({ columns: 160, rows: 50 })
  await ui.press(...(readOnly ? ["j", "enter"] : ["enter"]))
  assert.equal(ui.app.state.profile?.readOnly, readOnly)
  await run(ui, sql)
  return ui
}

/** Types a value in a column of the row under the cursor. */
async function fill(ui: TestInterface, column: string, text: string): Promise<void> {
  const { grid } = ui.app.state
  assert.ok(grid !== null)
  grid.goToColumn(grid.columns.findIndex(({ name }) => name === column))
  await ui.press("i")
  ui.terminal.press("end")
  ui.terminal.press("ctrl+u")
  ui.terminal.type(text)
  await ui.press("enter")
  assert.equal(ui.app.state.cellEditor, null, ui.screen())
}

/** Reviews the queue and applies it. */
async function apply(ui: TestInterface): Promise<void> {
  await ui.press("g", "3", "a")
  assert.notEqual(ui.app.state.review, null, ui.screen())
  await ui.press("enter")
  assert.equal(ui.app.state.review, null, ui.screen())
  assert.deepEqual(ui.app.state.queue.changes, [])
  focusPanel(ui.app.state, "results")
}

const queue = (ui: TestInterface) => ui.app.state.queue.changes
const keyOf = (change: Change) => (change.kind === "insert" ? "new" : change.key[0]?.value)
const messages = (ui: TestInterface) => ui.app.state.notifications.map(({ message }) => message)
const columnsOf = (change: Change | undefined) =>
  change?.kind === "insert" ? change.values.map(({ column }) => column) : []

test("3dd queues three deletions, u three times removes them, and nothing is written", async (t) => {
  const count = "SELECT count(*) FROM public.orders WHERE id <= 6"
  const before = db.psql(count)
  const ui = await openRows("SELECT * FROM public.orders WHERE id <= 6 ORDER BY id")
  t.after(ui.finish)
  await ui.press("j", "3", "d", "d")
  assert.deepEqual(queue(ui).map(keyOf), ["2", "3", "4"])
  assert.match(ui.screen(), /- ◻ +2 .*\n.*- ◻ +3 .*\n.*- ◻ +4 /)
  await ui.press("u", "u", "u")
  assert.deepEqual(queue(ui), [])
  assert.doesNotMatch(ui.screen(), /- ◻/)
  assert.equal(db.psql(count), before)
})

test("yyp copies an order without its number, and the copy is applied then deleted", async (t) => {
  const ui = await openRows("SELECT * FROM public.orders WHERE id = 42")
  t.after(ui.finish)
  const last = db.psql("SELECT max(id) FROM public.orders")
  const content = (where: string) =>
    db.psql(`SELECT to_jsonb(o) - 'id' - 'updated_at' FROM public.orders o WHERE ${where}`)
  await ui.press("y", "y", "p")
  assert.deepEqual(columnsOf(queue(ui)[0]), [
    "customer_id",
    "status",
    "total",
    "currency",
    "details",
    "shipped_at",
    "created_at",
    "updated_at",
  ])
  await apply(ui)
  assert.equal(content(`id > ${last}`), content("id = 42"))

  await run(ui, `SELECT * FROM public.orders WHERE id > ${last}`)
  await ui.press("d", "d")
  await apply(ui)
  assert.equal(content(`id > ${last}`), "")
  assert.match(ui.screen(), /No rows/)
})

test("a new row is flagged until it has what the table requires, then applied", async (t) => {
  const ui = await openRows("SELECT * FROM public.order_items WHERE id <= 3 ORDER BY id")
  t.after(ui.finish)
  const last = db.psql("SELECT max(id) FROM public.order_items")
  await ui.press("j", "o")
  assert.match(ui.screen(), /\+ ! new row needs order_id/)
  await ui.press("g", "3", "a")
  assert.match(
    ui.screen(),
    /A new row of public\.order_items has no value for order_id, product_id, quantity, unit_price\./,
  )
  await ui.press("escape", "g", "6")
  await fill(ui, "order_id", "42")
  await fill(ui, "product_id", "1")
  await fill(ui, "quantity", "3")
  await fill(ui, "unit_price", "2.50")
  assert.doesNotMatch(ui.screen(), /! new row/)
  // The server computes it.
  const { grid } = ui.app.state
  grid?.goToColumn(grid.columns.findIndex(({ name }) => name === "line_total"))
  await ui.press("i")
  assert.equal(ui.app.state.cellEditor, null)
  assert.match(messages(ui).join(), /order_items\.line_total is generated from other columns/)
  await apply(ui)
  assert.equal(
    db.psql(
      `SELECT order_id, product_id, quantity, line_total FROM public.order_items WHERE id > ${last}`,
    ),
    "42|1|3|7.50",
  )
})

test("a copy in a table with a key of several columns needs a new key", async (t) => {
  const ui = await openRows(
    "SELECT * FROM public.order_lines ORDER BY order_id, line_number LIMIT 3",
  )
  t.after(ui.finish)
  await ui.press("y", "y", "p")
  assert.deepEqual(columnsOf(queue(ui)[0]), ["product_id", "quantity", "unit_price"])
  assert.match(ui.screen(), /\+ ! new row needs order_id/)
})

describe("rows that cannot be added or deleted say why", () => {
  for (const [what, sql, reason] of [
    [
      "an aggregate",
      "SELECT status, count(*) FROM public.orders WHERE id < 9 GROUP BY status",
      "orders.id is not in the result.",
    ],
    [
      "a join",
      "SELECT o.id, c.id, c.name FROM public.orders o JOIN public.customers c ON c.id = o.customer_id LIMIT 3",
      "The rows come from several tables: orders and customers.",
    ],
    [
      "a table without a key",
      "SELECT * FROM public.newsletter_signups LIMIT 3",
      "newsletter_signups has no primary key.",
    ],
  ] as const) {
    test(what, async (t) => {
      const ui = await openRows(sql)
      t.after(ui.finish)
      for (const keys of [["o"], ["d", "d"], ["p"]]) {
        ui.app.state.notifications = []
        await ui.press(...keys)
        assert.deepEqual(messages(ui), [reason])
      }
      assert.deepEqual(queue(ui), [])
    })
  }

  test("a read-only profile", async (t) => {
    const ui = await openRows("SELECT * FROM public.orders LIMIT 3", true)
    t.after(ui.finish)
    await ui.press("d", "d")
    await ui.press("o")
    assert.deepEqual(messages(ui), ["This profile is read-only. Connect with another one to edit."])
    assert.deepEqual(queue(ui), [])
  })
})
