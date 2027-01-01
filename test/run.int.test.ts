// Runs statements from the SQL panel on a copy of the seed, through the real services.
import assert from "node:assert/strict"
import { writeFileSync } from "node:fs"
import { describe, test } from "node:test"
import type { Connection } from "../src/core/index.ts"
import { focusPanel, openObject } from "../src/ui/actions.ts"
import type { Position } from "../src/ui/editor/buffer.ts"
import { connectionsTo, readValue } from "./helpers/connection.ts"
import { createTestDatabase, otherSessions } from "./helpers/db.ts"
import { createTestProject, type TestInterface } from "./helpers/interface.ts"
import { timeLimit } from "./helpers/speed.ts"

const db = createTestDatabase()
const { targetWith, withConnection } = connectionsTo(db)
const { hostname, port } = new URL(db.url())
const profile = (name: string, readOnly: boolean) =>
  `[profiles.${name}]\nhost = "${hostname}"\nport = ${port}\ndatabase = "${db.name}"\nuser = "postuisql"\nread_only = ${readOnly}\n`
const project = createTestProject(profile("a-writer", false) + profile("b-reader", true))
// The password of each role of the development server is its name.
writeFileSync(project.pgpass, `${hostname}:${port}:*:postuisql:postuisql\n`, { mode: 0o600 })

interface Options {
  readonly line?: number
  readonly column?: number
  readonly readOnly?: boolean
}

const sleeping = `select count(*) from ${otherSessions} and state = 'active' and query like '%pg_sleep(%'`

/** Whether the server runs a statement that sleeps. Unlike psql, it does not block the interface. */
async function isSleeping(watcher: Connection): Promise<boolean> {
  return (await readValue(watcher, sleeping)) === "1"
}

/** Presses Enter on a statement that sleeps, and waits until the server runs it. */
async function startSleeping(ui: TestInterface, watcher: Connection): Promise<void> {
  ui.terminal.press("enter")
  for (let tries = 0; tries < 500; tries++) {
    if (await isSleeping(watcher)) {
      return
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 20))
  }
  assert.fail("The statement did not start.")
}

/** The interface connected to the seed, on the SQL panel, which holds `sql`. */
async function openEditor(sql: string, options: Options = {}): Promise<TestInterface> {
  const { line = 0, column = 0, readOnly = false } = options
  const ui = await project.open()
  await ui.press(...(readOnly ? ["j", "enter"] : ["enter"]))
  const { state } = ui.app
  assert.equal(state.profile?.readOnly, readOnly)
  openObject(state, { kind: "query", title: "scratch" }, sql)
  focusPanel(state, "sql")
  state.editor.vim.moveTo({ line, column })
  await ui.settle()
  return ui
}

async function command(ui: TestInterface, line: string): Promise<void> {
  ui.terminal.press(":")
  ui.terminal.type(line)
  await ui.press("enter")
}

const commands = (ui: TestInterface) => ui.app.state.run.results.map(({ command }) => command)
const cursorOf = (ui: TestInterface): Position => ui.app.state.editor.vim.buffer.cursor
const message = (ui: TestInterface) => ui.app.state.notifications.at(0)?.message ?? ""

async function firstRow(ui: TestInterface) {
  const window = await ui.app.state.run.results.at(-1)?.source?.fetch(0, 1)
  return window?.rows.at(0)
}

const countOrders = "select count(*) from public.orders"
const three = `select 41 + 1 as answer;\n${countOrders};\ninsert into public.newsletter_signups default values;`

describe("runs on the seed", () => {
  test("the statement under the cursor", async (t) => {
    const ui = await openEditor(three, { line: 1, column: 8 })
    t.after(ui.finish)
    await ui.press("enter")
    assert.deepEqual(commands(ui), ["SELECT"])
    assert.deepEqual(await firstRow(ui), [db.psql(countOrders)])
    assert.match(ui.screen(), / row 1 of 1 · count bigint · \d+ ms ─/)
  })

  test("the selection", async (t) => {
    const ui = await openEditor(three)
    t.after(ui.finish)
    await ui.press("V", "j", "enter")
    assert.deepEqual(commands(ui), ["SELECT", "SELECT"])
    assert.deepEqual(await firstRow(ui), [db.psql(countOrders)])
    // `select 41`, a part of a statement that can run too.
    await ui.press("g", "g", "v", "8", "l", "enter")
    assert.deepEqual(await firstRow(ui), ["41"])
  })

  test("the whole buffer, where each statement commits by itself", async (t) => {
    const sql =
      "create table run_log (id int);\ninsert into run_log values (1), (2);\nselct;\ninsert into run_log values (3);"
    const ui = await openEditor(sql)
    t.after(ui.finish)
    await command(ui, "run")
    assert.deepEqual(commands(ui), ["CREATE TABLE", "INSERT 0 2"])
    assert.match(message(ui), /^Statement 3 of 4: syntax error at or near "selct"$/)
    assert.deepEqual(cursorOf(ui), { line: 2, column: 0 })
    assert.equal(db.psql("select count(*) from run_log"), "2")
  })
})

test("a syntax error puts the cursor where the server says", async (t) => {
  const sql = "select 1;\nselect '🎉' as party,\n  id frm public.orders;"
  const ui = await openEditor(sql, { line: 1 })
  t.after(ui.finish)
  await ui.press("enter")
  assert.equal(message(ui), 'syntax error at or near "public"')
  assert.deepEqual(cursorOf(ui), { line: 2, column: 9 })
})

test("an unknown column does too, and in a statement that is not read in windows", async (t) => {
  const ui = await openEditor("update public.orders\nset nope = 1\nwhere id = 1")
  t.after(ui.finish)
  await ui.press("enter")
  assert.match(message(ui), /column "nope" of relation "orders" does not exist/)
  assert.deepEqual(cursorOf(ui), { line: 1, column: 4 })
})

test("DELETE FROM orders asks, and does nothing when declined", async (t) => {
  const before = db.psql(countOrders)
  const ui = await openEditor("DELETE FROM orders")
  t.after(ui.finish)
  await ui.press("enter")
  assert.match(ui.screen(), /Run on a-writer\?/)
  await ui.press("enter")
  assert.deepEqual(ui.app.state.run.results, [])
  assert.equal(db.psql(countOrders), before)
})

test("cancelling pg_sleep is over within a second, and the connection still works", async (t) => {
  await withConnection(targetWith(), async (watcher) => {
    const ui = await openEditor("select pg_sleep(30);\nselect 7;")
    t.after(ui.finish)
    // The fastest of three, because other programs can slow down one of them.
    const times: number[] = []
    while (times.length < 3 && !times.some((time) => time < timeLimit(1000))) {
      await startSleeping(ui, watcher)
      assert.equal(ui.app.state.busy.length, 1)
      const start = performance.now()
      await ui.press("ctrl+c")
      times.push(performance.now() - start)
      assert.deepEqual(ui.app.state.busy, [])
      assert.equal(ui.app.state.run.running, false)
      assert.equal(message(ui), "Cancelled.")
      assert.equal(await isSleeping(watcher), false)
    }
    assert.ok(Math.min(...times) < timeLimit(1000), `It took ${times.join(", ")} ms.`)
    await ui.press("j", "enter")
    assert.deepEqual(await firstRow(ui), ["7"])
  })
})

test("a read-only profile shows the error of the server for a write", async (t) => {
  const before = db.psql(countOrders)
  const ui = await openEditor("delete from public.orders", { readOnly: true })
  t.after(ui.finish)
  await ui.press("enter")
  assert.equal(
    message(ui),
    "This profile is read-only: cannot execute DELETE in a read-only transaction.",
  )
  assert.equal(db.psql(countOrders), before)
})

test("a transaction of the user spans several runs", async (t) => {
  const sql = "begin;\ncreate table in_transaction ();\nrollback;"
  const ui = await openEditor(sql)
  t.after(ui.finish)
  await ui.press("enter")
  assert.match(ui.screen(), /A transaction is open/)
  await ui.press("j", "enter")
  assert.deepEqual(commands(ui), ["CREATE TABLE"])
  await ui.press("j", "enter")
  assert.deepEqual(commands(ui), ["ROLLBACK"])
  assert.equal(db.psql("select to_regclass('in_transaction') is null"), "t")
})

test("cancelling a query in a transaction gives it up, and keeps the transaction", async (t) => {
  await withConnection(targetWith(), async (watcher) => {
    const ui = await openEditor("begin;\nselect pg_sleep(5);\nselect 7;")
    t.after(ui.finish)
    await ui.press("enter")
    ui.terminal.press("j")
    await startSleeping(ui, watcher)
    await ui.press("ctrl+c")
    assert.equal(
      ui.app.state.notifications.map((notification) => notification.message).at(-1),
      "Cancelled. The server still ends it, to keep the transaction open.",
    )
    await ui.press("j", "enter")
    assert.deepEqual(await firstRow(ui), ["7"])
    assert.equal(ui.app.state.session.connection?.transactionState, "in-transaction")
  })
})

describe("parameters", () => {
  /** Runs what is under the cursor, with these values in the form that opens. */
  async function runWith(ui: TestInterface, ...values: string[]): Promise<void> {
    await ui.press("enter")
    for (const [index, value] of values.entries()) {
      if (index > 0) {
        ui.terminal.press("tab")
      }
      ui.terminal.press("ctrl+u")
      ui.terminal.type(value)
    }
    await ui.press("enter")
  }

  test("a value is asked once and bound, and further rows are read with it", async (t) => {
    const ui = await openEditor("select * from public.orders where status = :status")
    t.after(ui.finish)
    await ui.press("enter")
    assert.match(ui.screen(), /› status/)
    ui.terminal.type("refunded")
    await ui.press("enter")
    assert.deepEqual(ui.app.state.dialogs, [])
    assert.equal(ui.app.state.run.failure, null)
    const source = ui.app.state.run.results.at(-1)?.source
    const status = source?.fields.findIndex(({ name }) => name === "status") ?? -1
    const window = await source?.fetch(1000, 5)
    assert.deepEqual(
      window?.rows.map((row) => row[status]),
      Array<string>(5).fill("refunded"),
    )
    const count = db.psql("select count(*) from public.orders where status = 'refunded'")
    assert.equal(String(await source?.countRows()), count)
  })

  test("a value with quotes is only ever a value", async (t) => {
    db.psql("create table quoted (id int, value text)")
    const value = `O'Brien"'); drop table quoted; --`
    const sql =
      "insert into quoted values (:id, :value);\nselect id from quoted where value = :value;"
    const ui = await openEditor(sql)
    t.after(ui.finish)
    await runWith(ui, "1", value)
    assert.deepEqual(commands(ui), ["INSERT 0 1"])
    assert.equal(db.psql("select value from quoted"), value)
    // The value is the last one used, so it is already in the form.
    await ui.press("j", "enter")
    await ui.press("enter")
    assert.deepEqual(await firstRow(ui), ["1"])
  })

  test("the declared types are checked before anything is sent", async (t) => {
    const sql =
      "-- @param since date = 31/12/2025\n-- @param least int = many\nselect 1 where now() > :since and 5 > :least"
    const ui = await openEditor(sql, { line: 2 })
    t.after(ui.finish)
    await ui.press("enter")
    await ui.press("enter")
    assert.match(ui.screen(), /is not a valid date/)
    assert.match(ui.screen(), /is not a valid integer/)
    assert.deepEqual(ui.app.state.run.results, [])
    ui.terminal.press("ctrl+u")
    ui.terminal.type("2025-12-31")
    ui.terminal.press("tab")
    ui.terminal.press("ctrl+u")
    ui.terminal.type("3")
    await ui.press("enter")
    assert.deepEqual(commands(ui), ["SELECT"])
    assert.equal(ui.app.state.run.failure, null)
  })

  test("cancelling the form does not run the statement", async (t) => {
    const before = db.psql("select count(*) from public.newsletter_signups")
    const ui = await openEditor("delete from public.newsletter_signups where :really::bool")
    t.after(ui.finish)
    await ui.press("enter")
    ui.terminal.type("true")
    await ui.press("escape")
    assert.equal(ui.app.state.run.running, false)
    assert.equal(db.psql("select count(*) from public.newsletter_signups"), before)
  })

  test("errors name the parameter as it is written", async (t) => {
    const ui = await openEditor("select 1 from public.orders where id = :id;\nselect 2 from :name;")
    t.after(ui.finish)
    await runWith(ui, "abc")
    assert.match(message(ui), /^:id: "abc" is not a valid bigint\./)
    ui.terminal.press("j")
    await runWith(ui, "orders")
    assert.equal(message(ui), 'syntax error at or near ":name"')
    assert.deepEqual(cursorOf(ui), { line: 1, column: 14 })
  })
})
