// Edits cells of a copy of the seed in the grid, through the real services.
import assert from "node:assert/strict"
import { writeFileSync } from "node:fs"
import { describe, test } from "node:test"
import { createTestDatabase } from "./helpers/db.ts"
import { createTestProject, type TestInterface } from "./helpers/interface.ts"
import { showRows } from "./helpers/rows.ts"

const db = createTestDatabase()
const { hostname, port } = new URL(db.url())
const profile = (name: string, readOnly: boolean) =>
  `[profiles.${name}]\nhost = "${hostname}"\nport = ${port}\ndatabase = "${db.name}"\nuser = "postuisql"\nread_only = ${readOnly}\n`
const project = createTestProject(profile("a-writer", false) + profile("b-reader", true))
// The password of each role of the development server is its name.
writeFileSync(project.pgpass, `${hostname}:${port}:*:postuisql:postuisql\n`, { mode: 0o600 })

/** The interface on the rows of a statement, with the cursor on a column of the first one. */
async function openRows(sql: string, column: string, readOnly = false): Promise<TestInterface> {
  const ui = await project.open({ columns: 160, rows: 50 })
  await ui.press(...(readOnly ? ["j", "enter"] : ["enter"]))
  assert.equal(ui.app.state.profile?.readOnly, readOnly)
  ui.app.run(() => showRows(ui.app, sql))
  await ui.settle()
  const { grid } = ui.app.state
  assert.ok(grid)
  grid.goToColumn(grid.columns.findIndex(({ name }) => name === column))
  ui.app.redraw()
  await ui.settle()
  return ui
}

async function retype(ui: TestInterface, text: string): Promise<void> {
  ui.terminal.press("end")
  ui.terminal.press("ctrl+u")
  ui.terminal.type(text)
  await ui.settle()
}

const message = (ui: TestInterface) => ui.app.state.notifications.at(0)?.message ?? ""

test("editing orders.status queues one update, and the database is unchanged", async (t) => {
  const read = "select id, status, updated_at from public.orders where id = 42"
  const before = db.psql(read)
  const ui = await openRows("select * from public.orders where id = 42", "status")
  t.after(ui.finish)
  const original = before.split("|")[1] ?? ""
  const wanted = original === "refunded" ? "paid" : "refunded"
  await ui.press("i")
  assert.equal(ui.app.state.cellEditor?.text, original)
  await retype(ui, "lost")
  await ui.press("enter")
  assert.match(ui.screen(), /"lost" is not a valid order_status\. Choose one of: /)
  await retype(ui, wanted)
  await ui.press("enter")
  const [change, ...others] = ui.app.state.queue.changes
  assert.deepEqual(others, [])
  assert.ok(change?.kind === "update")
  assert.deepEqual(change.relation, { schema: "public", name: "orders" })
  assert.deepEqual(change.key, [{ column: "id", value: "42" }])
  assert.deepEqual(change.edits, [
    { column: "status", from: original, to: { kind: "value", value: wanted } },
  ])
  assert.match(ui.screen(), new RegExp(`~ ◻ +42 .*${wanted}`))
  assert.equal(db.psql(read), before)

  await ui.press("u")
  assert.doesNotMatch(ui.screen(), /~ ◻/)
  await ui.press("ctrl+r")
  assert.match(ui.screen(), /~ ◻/)
  await ui.press("i")
  await retype(ui, original)
  await ui.press("enter")
  assert.deepEqual(ui.app.state.queue.changes, [])
  assert.doesNotMatch(ui.screen(), /~ ◻/)
})

test("every value of every type can be confirmed as it is without a change", async (t) => {
  const ui = await openRows("select * from public.type_samples order by id", "id")
  t.after(ui.finish)
  const { state } = ui.app
  const { grid } = state
  assert.ok(grid)
  const rows = Number(db.psql("select count(*) from public.type_samples"))
  for (let row = 0; row < rows; row++) {
    grid.goToRow(row)
    grid.goToColumn(0)
    ui.terminal.press("i")
    for (const _ of grid.columns) {
      assert.notEqual(state.cellEditor, null, `${row} ${grid.columns[grid.column]?.name}`)
      ui.terminal.press("tab")
    }
    assert.equal(state.cellEditor, null)
  }
  assert.deepEqual(state.queue.changes, [])
})

describe("a locked cell refuses with its reason", () => {
  for (const [what, sql, column, reason] of [
    [
      "an aggregate",
      "select status, count(*) from public.orders group by status",
      "count",
      "The query computes this value: it is not a column of a table.",
    ],
    [
      "a missing key",
      "select o.id, o.status, c.name from public.orders o join public.customers c on c.id = o.customer_id limit 3",
      "name",
      "customers.id is not in the result.",
    ],
    [
      "a table without a key",
      "select * from public.newsletter_signups limit 3",
      "source",
      "newsletter_signups has no primary key.",
    ],
    [
      "a generated column",
      "select * from public.products limit 3",
      "price_with_tax",
      "products.price_with_tax is generated from other columns.",
    ],
  ] as const) {
    test(what, async (t) => {
      const ui = await openRows(sql, column)
      t.after(ui.finish)
      await ui.press("i")
      assert.equal(ui.app.state.cellEditor, null)
      assert.equal(message(ui), reason)
    })
  }

  test("a read-only profile", async (t) => {
    const ui = await openRows("select * from public.orders limit 3", "status", true)
    t.after(ui.finish)
    await ui.press("enter")
    assert.equal(ui.app.state.cellEditor, null)
    assert.equal(message(ui), "This profile is read-only. Connect with another one to edit.")
  })
})
