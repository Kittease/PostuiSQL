// What the Results tab shows of a run: its rows, its command tag, its error.
import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { openUiTest, type UiTest } from "../../../test/helpers/ui.ts"
import { computedField, createFakeServices } from "../../core/fakes/index.ts"
import { type Notice, PgError } from "../../core/index.ts"
import { rowKeyOf } from "../../engines/postgresql/editability.ts"
import { focusPanel, openObject } from "../actions.ts"
import { countDelayMs } from "../grid/rows.ts"
import { openTable } from "../open-table.ts"

// Update the snapshots with: node --test --test-update-snapshots src/ui/run/results.test.ts
const asText = { serializers: [(value: string) => value] }

const events = { schema: "audit", name: "events" }
const orders = { schema: "public", name: "orders" }

/** The app connected to the first sample profile. */
async function connect(columns = 80, rows = 24): Promise<UiTest> {
  const ui = openUiTest({ columns, rows, services: createFakeServices() })
  await ui.settle()
  await press(ui, "enter")
  return ui
}

async function press(ui: UiTest, ...keys: string[]): Promise<void> {
  ui.press(...keys)
  await ui.settle()
}

/** Lets what was started reach a fake that holds it back. */
async function wait(ui: UiTest): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve))
  ui.terminal.settle()
}

async function open(ui: UiTest, relation = events): Promise<void> {
  ui.update(() => openTable(ui.app, relation))
  await ui.settle()
}

/** Runs a statement from the SQL panel, then goes to the results. */
async function run(ui: UiTest, sql: string): Promise<void> {
  ui.update((state) => {
    if (state.open === null) {
      openObject(state, { kind: "query", title: "scratch" })
    }
    state.editor.vim.replaceText(sql)
    focusPanel(state, "sql")
  })
  await press(ui, "g", "g", "enter")
  ui.update((state) => focusPanel(state, "results"))
}

/** Whether there is a grid. A failed comparison of the grid itself would print all of it. */
const hasGrid = (ui: UiTest): boolean => ui.app.state.grid !== null
const messages = (ui: UiTest) => ui.app.state.notifications.map(({ message }) => message)
const columnNames = (ui: UiTest) => ui.app.state.grid?.columns.map(({ name }) => name)
const unknownTable = 'relation "nope" does not exist'

for (const [columns, rows] of [
  [80, 24],
  [160, 50],
] as const) {
  test(`a table, an error above its rows, and a command, at ${columns}x${rows}`, async (t) => {
    const ui = await connect(columns, rows)
    ui.services.shop.respond("insert into orders default values", { command: "INSERT 0 1" })
    await open(ui)
    t.assert.snapshot(ui.screen(), asText)
    await run(ui, "select * from nope")
    t.assert.snapshot(ui.screen(), asText)
    await run(ui, "insert into orders default values")
    t.assert.snapshot(ui.screen(), asText)
  })
}

describe("opening a table", () => {
  test("shows its rows, with the focus on them and nothing to dismiss", async () => {
    const ui = await connect()
    await open(ui, orders)
    const { state } = ui.app
    assert.equal(state.editor.vim.buffer.text, "SELECT * FROM public.orders;")
    assert.deepEqual([state.focus, state.tab], ["results", "results"])
    assert.deepEqual(messages(ui), [])
    assert.match(ui.screen(), /◻ id pk +customer_id fk +status/)
    assert.match(ui.screen(), / row 1 of 64 · id bigint · 0 ms ─/)
  })

  test("shows the rows before the keys of their table are known", async () => {
    const ui = openUiTest({ services: createFakeServices() })
    await ui.settle()
    ui.services.catalog.pause()
    ui.press("enter")
    await wait(ui)
    ui.update(() => openTable(ui.app, orders))
    for (let turns = 0; turns < 5; turns++) {
      await wait(ui)
    }
    assert.match(ui.screen(), /◻ +id +customer_id +status/)
    assert.match(ui.screen(), /◻ +1064 /)
    assert.equal(ui.app.state.sources.length, 0)
    ui.services.catalog.resume()
    await ui.settle()
    assert.match(ui.screen(), /◻ id pk +customer_id fk +status/)
    assert.deepEqual(
      ui.app.state.sources.map(({ relation, key }) => [relation.name, key]),
      [["orders", [{ column: "id", index: 0 }]]],
    )
  })

  test("says that it runs, until its rows are there", async () => {
    const ui = await connect()
    ui.services.connections.current?.pause()
    ui.update(() => openTable(ui.app, orders))
    await wait(ui)
    assert.match(ui.screen(), /The statement is running\./)
    ui.services.connections.current?.resume()
    await ui.settle()
    assert.doesNotMatch(ui.screen(), /is running/)
    assert.match(ui.screen(), /◻ +1064 /)
  })

  test("that has no row says so, under its columns", async () => {
    const ui = await connect()
    const [table] = ui.services.shop.tables.filter(({ relation }) => relation.name === "orders")
    assert.ok(table)
    table.rows = []
    await open(ui, orders)
    assert.match(ui.screen(), /◻ id pk .*\n.*No rows/)
    assert.match(ui.screen(), / row 0 of 0 · id bigint /)
  })

  test("that fails shows why, and does nothing while a statement runs", async () => {
    const ui = await connect()
    await open(ui, { schema: "public", name: "nope" })
    assert.equal(hasGrid(ui), false)
    assert.match(ui.screen(), /relation "public\.nope" does not exist|relation "nope" does not/)
    ui.services.connections.current?.pause()
    ui.update(() => openTable(ui.app, orders))
    await wait(ui)
    ui.update(() => openTable(ui.app, events))
    await wait(ui)
    assert.match(messages(ui).join(), /A statement is still running\./)
    ui.services.connections.current?.resume()
    await ui.settle()
    assert.deepEqual(ui.app.state.open, { kind: "table", relation: orders })
  })
})

describe("the footer", () => {
  test("has the estimate, then the exact count without a key", async () => {
    const ui = await connect()
    await open(ui)
    assert.match(ui.screen(), / row 1 of ~48000000 · id bigint · 0 ms ─/)
    await press(ui, "j", "l")
    assert.match(ui.screen(), / row 2 of ~48000000 · at timestamptz · 0 ms ─/)
    ui.advance(countDelayMs)
    await ui.settle()
    assert.match(ui.screen(), / row 2 of 5000 · at timestamptz · 0 ms ─/)
  })

  test("has the exact count after G, which goes to the last row", async () => {
    const ui = await connect()
    await open(ui)
    await press(ui, "G")
    assert.match(ui.screen(), / row 5000 of 5000 · id bigint /)
    assert.match(ui.screen(), /◻ +5000 .*\n.* row 5000 of 5000/)
  })

  test("does not count the rows in a transaction, where a count cannot be given up", async () => {
    const ui = await connect()
    await run(ui, "begin")
    await run(ui, "select * from audit.events")
    ui.advance(countDelayMs)
    await ui.settle()
    assert.match(ui.screen(), /A transaction is open\. COMMIT keeps its changes/)
    assert.match(ui.screen(), / row 1 of ~48000000 /)
  })

  test("has the time that the last rows took", async () => {
    const ui = await connect()
    await open(ui)
    ui.services.connections.current?.pause()
    ui.press("1", "0", "0", "0", "j")
    await wait(ui)
    ui.advance(42)
    ui.services.connections.current?.resume()
    await ui.settle()
    assert.match(ui.screen(), / row 1001 of ~48000000 · id bigint · \d+ ms ─/)
    assert.equal(ui.app.state.grid?.durationMs, 42)
  })

  test("has the command of a statement that ran once, and says when rows are missing", async () => {
    const ui = await connect(160, 50)
    const sql = "update orders set total = 0 where true returning id"
    const rows = Array.from({ length: 1200 }, (_, index) => [String(index)])
    ui.services.shop.respond(sql, {
      fields: [computedField("id", 20)],
      rows,
      command: "UPDATE 1200",
    })
    await run(ui, sql)
    await press(ui, "G")
    assert.match(ui.screen(), / row 1000 of the first 1000 · id bigint · UPDATE 1200 · 0 ms ─/)
  })
})

describe("keys", () => {
  test("never wait for the rows: the cursor moves while nothing answers", async () => {
    const ui = await connect()
    await open(ui)
    const { grid } = ui.app.state
    assert.ok(grid)
    ui.services.connections.current?.pause()
    let last = grid.row
    for (let presses = 0; presses < 200; presses++) {
      // `press` returns once the key was handled and the screen drawn, without a turn of the loop.
      ui.press("ctrl+d")
      assert.ok(grid.row > last)
      last = grid.row
    }
    assert.match(ui.screen(), /│ +… +…/)
    ui.services.connections.current?.resume()
    await ui.settle()
    assert.ok(grid.rowAt(last) !== undefined)
    // What was scrolled past was given up, and not read afterwards.
    assert.ok(grid.loadedCount <= 1000, String(grid.loadedCount))
  })
})

describe("an error", () => {
  test("is above the rows of the statement before, until it is dismissed", async () => {
    const ui = await connect()
    await open(ui, orders)
    await press(ui, "3", "j")
    const hint = "Create it first."
    const error = { severity: "ERROR", code: "42P01", message: unknownTable, hint }
    ui.services.shop.failOn("nope", new PgError(error))
    await run(ui, "select * from nope")
    assert.match(ui.screen(), /│ relation "nope" does not exist +│\n.*│ Hint: Create it first\./)
    assert.match(ui.screen(), /◻ id pk +customer_id fk/)
    assert.match(ui.screen(), / row 4 of 64 /)
    await press(ui, "escape")
    assert.doesNotMatch(ui.screen(), /nope" does not|Create it/)
    assert.match(ui.screen(), / row 4 of 64 /)
  })

  test("leaves at least half of the panel to the rows", async () => {
    const ui = await connect()
    await open(ui, orders)
    const message = "too long ".repeat(200).trim()
    ui.services.shop.failOn("nope", new PgError({ severity: "ERROR", code: "42P01", message }))
    await run(ui, "select * from nope")
    assert.match(ui.screen(), /too long[ a-z]*… │/)
    assert.match(ui.screen(), /◻ id pk/)
    assert.match(ui.screen(), /◻ +1064 /)
  })
})

test("the notices of a query are above its rows, up to three", async () => {
  const ui = await connect()
  const notices = Array.from({ length: 5 }, (_, index): Notice => {
    return { severity: "NOTICE", code: "00000", message: `n${index}`, detail: null, hint: null }
  })
  const fields = [computedField("x", 20)]
  ui.services.shop.respond("select f()", { fields, rows: [["1"]], command: "SELECT 1", notices })
  await run(ui, "select f()")
  assert.match(
    ui.screen(),
    /NOTICE: n0 .*\n.*NOTICE: n1 .*\n.*NOTICE: n2 .*\n.*And 2 more notices\./,
  )
  assert.match(ui.screen(), /◻ x/)
})

describe("R", () => {
  test("reads the rows again, with the cursor and the columns where they were", async () => {
    const ui = await connect()
    await open(ui, orders)
    await press(ui, "2", "0", "j", "l", "z", "c")
    const [table] = ui.services.shop.tables.filter(({ relation }) => relation.name === "orders")
    assert.ok(table)
    table.rows = table.rows.slice(0, 40)
    await press(ui, "R")
    assert.equal(ui.app.state.grid?.row, 20)
    assert.match(ui.screen(), / row 21 of 40 · 1 hidden column · status /)
    assert.doesNotMatch(ui.screen(), /customer_id/)
  })

  test("runs the statement of the rows, not what the SQL panel has now", async () => {
    const ui = await connect()
    await run(ui, "select id from orders")
    ui.update((state) => state.editor.vim.replaceText("select name from customers"))
    await press(ui, "R")
    assert.deepEqual(columnNames(ui), ["id"])
    assert.equal(ui.app.state.editor.vim.buffer.text, "select name from customers")
  })

  test("asks before a statement writes a second time", async () => {
    const ui = await connect()
    ui.services.shop.respond("insert into orders default values", { command: "INSERT 0 1" })
    await run(ui, "insert into orders default values")
    const sent = () => ui.services.connections.current?.statements.length
    assert.equal(sent(), 1)
    await press(ui, "R")
    assert.match(ui.screen(), /Run again on shop-local\?/)
    await press(ui, "enter")
    assert.equal(sent(), 1)
    await press(ui, "R")
    await press(ui, "y")
    assert.equal(sent(), 2)
  })

  test("tries again what failed, when there are no rows", async () => {
    const ui = await connect()
    ui.services.connections.current?.failNext(
      new PgError({ severity: "ERROR", code: "57014", message: "too slow" }),
    )
    await run(ui, "select id from orders")
    assert.equal(hasGrid(ui), false)
    await press(ui, "R")
    assert.deepEqual(columnNames(ui), ["id"])
  })

  test("says when nothing was run", async () => {
    const ui = await connect()
    await press(ui, "g", "6", "R")
    assert.deepEqual(messages(ui), ["Nothing was run yet. Run a statement first."])
  })
})

test("another statement of the same query keeps the hidden columns, another table does not", async () => {
  const ui = await connect()
  await run(ui, "select id, status from orders")
  await press(ui, "l", "z", "c")
  await run(ui, "select id, status, total from orders")
  assert.match(ui.screen(), / row 1 of 64 · 1 hidden column · id /)
  await open(ui, orders)
  await press(ui, "y")
  assert.equal(ui.app.state.grid?.hiddenCount, 0)
})

test("a table that is joined to another one keeps the rows of both apart", async () => {
  const ui = await connect()
  const sql = "select o.id, c.name from orders o join customers c on c.id = o.customer_id"
  const tables = ui.services.shop.tables
  const field = (table: string, column: string) => {
    const relation = tables.find((one) => one.relation.name === table)?.relation
    const number = relation?.columns.find(({ name }) => name === column)?.number ?? 0
    const plain = computedField(column, 20)
    return { ...plain, tableOid: relation?.oid ?? 0, columnNumber: number }
  }
  const fields = [field("orders", "id"), field("customers", "name"), field("customers", "id")]
  ui.services.shop.respond(sql, { fields, rows: [["1", "Ada", "2"]], command: "SELECT 1" })
  await run(ui, sql)
  assert.deepEqual(
    ui.app.state.sources.map(({ relation, key, columns }) => [relation.name, key, columns.length]),
    [
      ["orders", [{ column: "id", index: 0 }], 1],
      ["customers", [{ column: "id", index: 2 }], 2],
    ],
  )
})

test("the rows are no longer read once the interface has closed", async () => {
  const ui = await connect()
  await open(ui)
  ui.services.connections.current?.pause()
  ui.advance(countDelayMs)
  ui.app.detach()
  await ui.app.idle()
  assert.equal(ui.app.state.grid?.isClosed, true)
})

test("selected rows are known by the key of their table, but not in a join", () => {
  const catalog = createFakeServices().shop.snapshot()
  const customers = catalog.relations.find(({ name }) => name === "customers")
  const id = customers?.columns.find(({ name }) => name === "id")
  const place = { tableOid: customers?.oid ?? 0, columnNumber: id?.number ?? 0 }
  const fields = [computedField("two", 20), { ...computedField("id", 20), ...place }]
  assert.deepEqual(rowKeyOf(fields, "select 1 + 1 as two, id from customers", catalog), [1])
  // Each customer is there once for each of its orders.
  const join = "select 1 + 1, c.id from customers c join orders o on o.customer_id = c.id"
  assert.deepEqual(rowKeyOf(fields, join, catalog), [])
})

test("selected rows are no longer selected once the statement runs again", async () => {
  const ui = await connect()
  await open(ui, orders)
  await press(ui, "j", "space")
  assert.match(ui.screen(), /◼ +1063 /)
  assert.match(ui.screen(), / · 1 selected · /)
  await press(ui, "R")
  assert.doesNotMatch(ui.screen(), /◼|selected/)
})
