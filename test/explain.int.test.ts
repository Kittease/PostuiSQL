// The Explain tab on a copy of the seed, through the real services.
import assert from "node:assert/strict"
import { writeFileSync } from "node:fs"
import { test } from "node:test"
import { focusPanel, openObject } from "../src/ui/actions.ts"
import { totalMs, writeMs } from "../src/ui/explain/plan-rows.ts"
import { createTestDatabase } from "./helpers/db.ts"
import { createTestProject, type TestInterface } from "./helpers/interface.ts"

const db = createTestDatabase()
const { hostname, port } = new URL(db.url())
const profile = (name: string, readOnly: boolean) =>
  `[profiles.${name}]\nhost = "${hostname}"\nport = ${port}\ndatabase = "${db.name}"\nuser = "postuisql"\nread_only = ${readOnly}\n`
const project = createTestProject(profile("a-writer", false) + profile("b-reader", true))
// The password of each role of the development server is its name.
writeFileSync(project.pgpass, `${hostname}:${port}:*:postuisql:postuisql\n`, { mode: 0o600 })

/** The interface connected to the seed, with `sql` in the SQL panel, once `line` was typed. */
async function explain(sql: string, line: string, readOnly = false): Promise<TestInterface> {
  const ui = await project.open()
  await ui.press(...(readOnly ? ["j", "enter"] : ["enter"]))
  assert.equal(ui.app.state.profile?.readOnly, readOnly)
  openObject(ui.app.state, { kind: "query", title: "scratch" }, sql)
  focusPanel(ui.app.state, "results")
  ui.terminal.press(":")
  ui.terminal.type(line)
  await ui.press("enter")
  return ui
}

const message = (ui: TestInterface) => ui.app.state.notifications.at(0)?.message ?? ""

test("a join of orders and customers is a tree whose root has the total time", async (t) => {
  const sql =
    "select o.id, c.name from public.orders o join public.customers c on c.id = o.customer_id"
  const ui = await explain(sql, "explain analyze")
  t.after(ui.finish)
  const rows = ui.app.state.explain.shown?.rows ?? []
  const [root] = rows
  assert.ok(root !== undefined && root !== null)
  const time = root.node.inclusiveMs ?? 0
  assert.ok(time > 0)
  // What each node did alone adds up to the root, within the rounding of the server.
  const own = rows.reduce((sum, row) => sum + (row?.node.exclusiveMs ?? 0), 0)
  assert.ok(Math.abs(own - time) < 0.01 * rows.length, `${own} is not ${time}`)
  assert.equal(totalMs(rows), time)
  const screen = ui.terminal.screen()
  assert.ok(screen.some((line) => line.includes(`Total ${writeMs(time)}`)))
  // With a mark when the root is also the slowest node.
  assert.ok(screen.some((line) => /Join|Loop/.test(line) && line.includes(`${writeMs(time)} `)))
  // From the state: a narrow screen cuts the names.
  const labels = ui.app.state.explain.list.items.map(({ label }) => label)
  assert.ok(labels.some((label) => / on orders o$/.test(label)))
  assert.ok(labels.some((label) => / on customers c$/.test(label)))
})

test(":explain analyze of an UPDATE leaves the data as it was", async (t) => {
  const sum = "select sum(total), count(*) from public.orders"
  const before = db.psql(sum)
  const ui = await explain("update public.orders set total = total + 1", "explain analyze")
  t.after(ui.finish)
  assert.match(message(ui), /^Measured in .* What it changed was undone\.$/)
  assert.match(ui.screen(), /Update on orders/)
  assert.equal(ui.app.state.session.connection?.transactionState, "idle")
  assert.equal(db.psql(sum), before)
})

test("a read-only profile refuses to measure a write, even one that hides", async (t) => {
  const update = await explain("update public.orders set total = 0", "explain analyze", true)
  t.after(update.finish)
  assert.match(message(update), /^This profile is read-only, and :explain analyze would run/)
  assert.equal(update.app.state.explain.shown, null)
  db.psql(`create function public.forget() returns void language sql
    as 'delete from public.order_line_returns'`)
  const hidden = await explain("select public.forget()", "explain analyze", true)
  t.after(hidden.finish)
  assert.match(message(hidden), /^This profile is read-only: cannot execute DELETE/)
})

test("an error puts the cursor on its place", async (t) => {
  const ui = await explain("select 1;\nselect '🎉', nope from public.orders", "explain")
  t.after(ui.finish)
  ui.app.state.editor.vim.moveTo({ line: 1, column: 0 })
  ui.terminal.press(":")
  ui.terminal.type("explain analyze")
  await ui.press("enter")
  assert.match(message(ui), /column "nope" does not exist/)
  assert.deepEqual(ui.app.state.editor.vim.buffer.cursor, { line: 1, column: 12 })
})

test("a parameter is measured with its value, and an error after it is found", async (t) => {
  const sql = "select * from public.orders where id <= :last"
  const ui = await explain(sql, "explain analyze")
  t.after(ui.finish)
  ui.terminal.type("7")
  await ui.press("enter")
  assert.equal(ui.app.state.explain.shown?.rows.at(0)?.node.actualRows, 7)
  openObject(ui.app.state, { kind: "query", title: "scratch" }, `${sql} and nope = 1`)
  ui.terminal.press(":")
  ui.terminal.type("explain")
  await ui.press("enter")
  // The form starts from the last value.
  await ui.press("enter")
  assert.match(message(ui), /column "nope" does not exist/)
  assert.equal(ui.app.state.editor.vim.buffer.cursor.column, `${sql} and `.length)
})
