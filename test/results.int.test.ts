// The rows of the seed in the Results tab, through the real services.
import assert from "node:assert/strict"
import { writeFileSync } from "node:fs"
import { test } from "node:test"
import { focusPanel, openObject } from "../src/ui/actions.ts"
import { removeBuffer } from "../src/ui/buffers/buffers.ts"
import { openTable } from "../src/ui/open-table.ts"
import { createTestDatabase } from "./helpers/db.ts"
import { createTestProject, type TestInterface } from "./helpers/interface.ts"
import { timeLimit } from "./helpers/speed.ts"

const db = createTestDatabase()
const { hostname, port } = new URL(db.url())
const project = createTestProject(
  `[profiles.seed]\nhost = "${hostname}"\nport = ${port}\ndatabase = "${db.name}"\nuser = "postuisql"\n`,
)
// The password of each role of the development server is its name.
writeFileSync(project.pgpass, `${hostname}:${port}:*:postuisql:postuisql\n`, { mode: 0o600 })

const events = { schema: "audit", name: "events" }

/** The interface connected to the seed. */
async function connect(): Promise<TestInterface> {
  const ui = await project.open({ columns: 160, rows: 50 })
  await ui.press("enter")
  assert.notEqual(ui.app.state.profile, null)
  return ui
}

/** The id of a row of `audit.events`, in the order of the table, which is not that of the ids. */
function idAt(index: number): string | undefined {
  const order = "set synchronize_seqscans = off; set max_parallel_workers_per_gather = 0"
  return db.psql(`${order}; select id from audit.events limit 1 offset ${index}`).split("\n").at(-1)
}

const turn = () => new Promise<void>((resolve) => setImmediate(resolve))

/** Waits until the screen shows something, without waiting for what else is running. */
async function until(ui: TestInterface, shown: RegExp): Promise<void> {
  const end = performance.now() + 60_000
  while (!shown.test(ui.screen())) {
    assert.ok(performance.now() < end, `Not shown: ${shown}\n${ui.screen()}`)
    await new Promise<void>((resolve) => setTimeout(resolve, 1))
    ui.terminal.settle()
  }
}

/** Runs a statement from the SQL panel, always in the same buffer, then goes to the results. */
async function run(ui: TestInterface, sql: string): Promise<void> {
  const { state } = ui.app
  if (state.open === null) {
    openObject(state, { kind: "query", title: "scratch" })
  }
  state.editor.vim.replaceText(sql)
  focusPanel(state, "sql")
  await ui.press("enter")
  focusPanel(state, "results")
  await ui.settle()
}

test("a million rows are on the screen within 300 ms, then they are counted", async (t) => {
  const ui = await connect()
  t.after(ui.finish)
  // The fastest of five, because other programs can slow down some of them.
  const times: number[] = []
  while (times.length < 5 && !times.some((time) => time < timeLimit(300))) {
    await ui.settle()
    // Opening it again would only show the rows that are there.
    const { state } = ui.app
    removeBuffer(state, state.buffers.active)?.grid?.close()
    await ui.settle()
    const start = performance.now()
    ui.app.run(async () => openTable(ui.app, events))
    await until(ui, /◻ +1 {2}\d{4}-/)
    times.push(performance.now() - start)
  }
  t.diagnostic(`rows of audit.events on the screen: ${times.map(Math.round).join(", ")} ms`)
  assert.ok(Math.min(...times) < timeLimit(300), `It took ${times.join(", ")} ms.`)
  await until(ui, /◻ id pk /)
  await until(ui, / row 1 of (~\d+|1000000) · id bigint · \d+ ms ─/)
  // Nobody pressed a key.
  await until(ui, / row 1 of 1000000 · id bigint · \d+ ms ─/)
})

test("holding Ctrl+d never waits for the rows, and they follow", async (t) => {
  const ui = await connect()
  t.after(ui.finish)
  ui.app.run(async () => openTable(ui.app, events))
  await until(ui, /◻ +1 {2}\d{4}-/)
  const { grid } = ui.app.state
  assert.ok(grid)
  const times: number[] = []
  let missing = 0
  for (let presses = 0; presses < 400; presses++) {
    const before = grid.row
    const start = performance.now()
    // It returns once the key was handled and the screen drawn: the server cannot answer meanwhile.
    ui.terminal.press("ctrl+d")
    times.push(performance.now() - start)
    assert.ok(grid.row > before)
    missing += grid.rowAt(grid.row) === undefined ? 1 : 0
    // As a terminal that repeats a key does, the next one comes a moment later.
    await turn()
  }
  times.sort((one, other) => one - other)
  const middle = times[200] ?? 0
  t.diagnostic(
    `Ctrl+d: ${middle.toFixed(1)} ms, at most ${times.at(-1)?.toFixed(1)} ms, ${missing} of 400 on a row not read yet`,
  )
  // A frame at 60 images a second.
  assert.ok(middle < timeLimit(16), `A key took ${middle} ms.`)
  await ui.settle()
  assert.equal(grid.rowAt(grid.row)?.[0], idAt(grid.row))
  assert.deepEqual(ui.app.state.notifications, [])
})

test("G goes to the true last row, with the exact count", async (t) => {
  const ui = await connect()
  t.after(ui.finish)
  ui.app.run(async () => openTable(ui.app, events))
  await until(ui, /◻ +1 {2}\d{4}-/)
  await ui.press("G")
  await until(ui, /◻ +1000000 .*\n.* row 1000000 of 1000000 · id bigint /)
  const { grid } = ui.app.state
  assert.equal(grid?.rowAt(999_999)?.[0], idAt(999_999))
})

test("an error is above the rows until it is dismissed", async (t) => {
  const ui = await connect()
  t.after(ui.finish)
  await run(ui, "select id, nope from public.orders")
  assert.match(ui.screen(), /column "nope" does not exist/)
  await run(ui, "select id, status from public.orders")
  await run(ui, "select idd from public.orders")
  assert.match(ui.screen(), /│ column "idd" does not exist +│\n.*Hint: Perhaps you meant/)
  assert.match(ui.screen(), /◻ id pk +status/)
  await ui.press("escape")
  assert.doesNotMatch(ui.screen(), /idd" does not exist/)
  assert.match(ui.screen(), /◻ id pk +status/)
})

test("INSERT shows its tag, and R asks before it inserts again", async (t) => {
  db.psql("create table inserted (id int generated always as identity)")
  const ui = await connect()
  t.after(ui.finish)
  await run(ui, "insert into inserted default values")
  assert.match(ui.screen(), /│ INSERT 0 1 · \d+ ms/)
  await ui.press("R")
  assert.match(ui.screen(), /Run again on seed\?/)
  await ui.press("enter")
  assert.equal(db.psql("select count(*) from inserted"), "1")
  // The table is newer than the catalog that was read: its rows are shown all the same.
  await run(ui, "select * from inserted")
  assert.match(ui.screen(), / row 1 of 1 · id integer /)
  assert.deepEqual(ui.app.state.sources, [])
})

test("a statement does not wait for the count of the rows on the screen", async (t) => {
  const ui = await connect()
  t.after(ui.finish)
  // Counting it takes more than ten seconds.
  await run(ui, "select id, pg_sleep(case when id > 400 then 0.01 else 0 end) from audit.events")
  await new Promise<void>((resolve) => setTimeout(resolve, 600))
  const start = performance.now()
  await run(ui, "select 7 as seven")
  const time = performance.now() - start
  assert.match(ui.screen(), /◻ seven/)
  assert.ok(time < timeLimit(5000), `It took ${time} ms.`)
})

test("the rows of two buffers are read by turns, each with its own count", async (t) => {
  const ui = await connect()
  t.after(ui.finish)
  const { state } = ui.app
  await run(ui, "select id from public.orders order by id")
  const orders = Number(db.psql("select count(*) from public.orders"))
  ui.app.run(async () => openTable(ui.app, events))
  await until(ui, /◻ +1 {2}\d{4}-/)
  await ui.press("5", "0", "0", "0", "j")
  assert.equal(state.grid?.rowAt(5000)?.[0], idAt(5000))
  await ui.press("ctrl+o")
  await ui.press("G")
  const last = db.psql("select max(id) from public.orders")
  await until(ui, new RegExp(`◻ +${last} .*\\n.* row ${orders} of ${orders} · id bigint `))
  assert.deepEqual(
    state.sources.map(({ relation }) => relation.name),
    ["orders"],
  )
  await ui.press("g", "i")
  assert.match(ui.screen(), / row 5001 of (~\d+|1000000) · id bigint /)
  await until(ui, / row 5001 of 1000000 · id bigint /)
  // Rows that were not read before the buffer was left.
  await ui.press("5", "0", "0", "0", "j")
  assert.equal(state.grid?.rowAt(10_000)?.[0], idAt(10_000))
  assert.deepEqual(
    state.sources.map(({ relation }) => relation.name),
    ["events"],
  )
})
