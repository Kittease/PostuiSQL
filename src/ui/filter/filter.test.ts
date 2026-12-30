// The keys of the grid that filter and sort its rows, and `:where`.
import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { openUiTest, type UiTest } from "../../../test/helpers/ui.ts"
import { computedField, createFakeServices } from "../../core/fakes/index.ts"
import { focusPanel, openObject } from "../actions.ts"
import { openTable } from "../open-table.ts"
import { longestValue } from "./filter.ts"

// Update the snapshots with: node --test --test-update-snapshots src/ui/filter/filter.test.ts
const asText = { serializers: [(value: string) => value] }

const orders = "SELECT * FROM public.orders;"
/** The columns of `public.orders`. */
const status = 2
const total = 3

const sqlOf = (ui: UiTest) => ui.app.state.editor.vim.buffer.text
const messages = (ui: UiTest) => ui.app.state.notifications.map(({ message }) => message)
const chips = (ui: UiTest) => ui.app.state.filter.chips
const ran = (ui: UiTest) => ui.services.connections.current?.statements.length ?? 0

async function press(ui: UiTest, ...keys: string[]): Promise<void> {
  ui.press(...keys)
  await ui.settle()
}

async function command(ui: UiTest, line: string): Promise<void> {
  ui.press(":")
  ui.terminal.type(line)
  await press(ui, "enter")
}

/** Lets what was started reach a fake that holds it back. */
async function wait(ui: UiTest): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve))
  ui.terminal.settle()
}

/** The app connected to the first sample profile. */
async function connect(columns = 80, rows = 24): Promise<UiTest> {
  const ui = openUiTest({ columns, rows, services: createFakeServices() })
  await ui.settle()
  await press(ui, "enter")
  return ui
}

/** The rows of `public.orders`, with the focus on them. */
async function openOrders(columns?: number, rows?: number): Promise<UiTest> {
  const ui = await connect(columns, rows)
  ui.update(() => openTable(ui.app, { schema: "public", name: "orders" }))
  await ui.settle()
  return ui
}

/** Puts a text in the SQL panel, runs its first statement, then goes to the rows. */
async function run(ui: UiTest, sql: string): Promise<void> {
  ui.update((state) => {
    openObject(state, { kind: "query", title: "scratch" }, sql)
    focusPanel(state, "sql")
  })
  await press(ui, "enter")
  ui.update((state) => focusPanel(state, "results"))
}

/** Moves the cursor to a column, and to the first row with that value when one is given. */
function goTo(ui: UiTest, column: number, value?: string): void {
  ui.update(({ grid }) => {
    grid?.goToColumn(column)
    if (value !== undefined) {
      grid?.goToRow(grid.findRow((row) => row[column] === value) ?? -1)
    }
  })
}

/** The values of a column, in the order of the rows. */
function valuesOf(ui: UiTest, column: number): (string | null)[] {
  const { grid } = ui.app.state
  return Array.from({ length: grid?.rowCount ?? 0 }, (_, row) => grid?.rowAt(row)?.[column] ?? null)
}

for (const [columns, rows] of [
  [80, 24],
  [160, 50],
] as const) {
  test(`f on a value, then s twice on a column, at ${columns}x${rows}`, async (t) => {
    const ui = await openOrders(columns, rows)
    const all = valuesOf(ui, status).filter((value) => value === "paid").length
    goTo(ui, status, "paid")
    await press(ui, "f")
    await press(ui, "l", "s")
    await press(ui, "s")
    assert.equal(
      sqlOf(ui),
      "SELECT * FROM public.orders\nWHERE status = 'paid'\nORDER BY total DESC;",
    )
    assert.deepEqual(valuesOf(ui, status), Array(all).fill("paid"))
    const totals = valuesOf(ui, total).map(Number)
    assert.deepEqual(
      totals,
      totals.toSorted((one, other) => other - one),
    )
    assert.deepEqual(messages(ui), [])
    t.assert.snapshot(ui.screen(), asText)
  })
}

describe("s", () => {
  test("sorts up, then down, then no longer, and stays on its column", async () => {
    const ui = await openOrders()
    await press(ui, "j", "l", "l", "l", "s")
    assert.equal(sqlOf(ui), "SELECT * FROM public.orders\nORDER BY total;")
    assert.deepEqual(chips(ui), ["total ▲"])
    const { grid } = ui.app.state
    assert.deepEqual([grid?.row, grid?.column], [0, total])
    assert.equal(grid?.columns[total]?.sort, "ascending")
    await press(ui, "s")
    assert.deepEqual(chips(ui), ["total ▼"])
    await press(ui, "s")
    assert.equal(sqlOf(ui), orders)
    assert.deepEqual(chips(ui), [])
    assert.equal(ui.app.state.grid?.columns[total]?.sort, null)
  })

  test("on another column adds it after the first one", async () => {
    const ui = await openOrders()
    goTo(ui, status)
    await press(ui, "s")
    goTo(ui, total)
    await press(ui, "s")
    await press(ui, "s")
    assert.equal(sqlOf(ui), "SELECT * FROM public.orders\nORDER BY status, total DESC;")
    goTo(ui, status)
    await press(ui, "s")
    await press(ui, "s")
    assert.equal(sqlOf(ui), "SELECT * FROM public.orders\nORDER BY total DESC;")
  })

  test("goes on from the sort that was typed", async () => {
    const ui = await connect()
    await run(ui, "select id, total from orders order by total asc")
    assert.deepEqual(chips(ui), ["total ▲"])
    goTo(ui, 1)
    await press(ui, "s")
    assert.equal(sqlOf(ui), "select id, total from orders order by total DESC")
  })

  test("wraps a query with a LIMIT, so that the same rows are sorted", async () => {
    const ui = await connect()
    await run(ui, "select id, total from orders limit 5;")
    const before = valuesOf(ui, 0)
    goTo(ui, 1)
    await press(ui, "s")
    assert.equal(
      sqlOf(ui),
      "SELECT * FROM (select id, total from orders limit 5) AS q\nORDER BY total;",
    )
    assert.deepEqual(messages(ui), [])
    assert.deepEqual(valuesOf(ui, 0).toSorted(), before.toSorted())
  })

  test("is refused on a type without an order, and on a repeated name", async () => {
    const ui = await connect()
    ui.services.shop.respond("select 1 as j, 2 as a, 3 as a", {
      fields: [computedField("j", 114), computedField("a"), computedField("a")],
      rows: [["{}", "2", "3"]],
    })
    await run(ui, "select 1 as j, 2 as a, 3 as a")
    const count = ran(ui)
    await press(ui, "s")
    assert.match(messages(ui).at(-1) ?? "", /^PostgreSQL has no order for the type of "j"\.$/)
    goTo(ui, 2)
    await press(ui, "s")
    assert.match(messages(ui).at(-1) ?? "", /^Several columns are named "a"\. Give this one/)
    await press(ui, "f")
    assert.equal(sqlOf(ui), "select 1 as j, 2 as a, 3 as a")
    assert.equal(ran(ui), count)
  })
})

describe("f", () => {
  test("on NULL keeps the rows without a value", async () => {
    const ui = await openOrders()
    const { grid } = ui.app.state
    const column = grid?.columns.findIndex((_, index) => valuesOf(ui, index).includes(null)) ?? -1
    assert.ok(column >= 0)
    const count = valuesOf(ui, column).filter((value) => value === null).length
    ui.update((state) => {
      state.grid?.goToColumn(column)
      state.grid?.goToRow(valuesOf(ui, column).indexOf(null))
    })
    await press(ui, "f")
    assert.match(sqlOf(ui), /\nWHERE \w+ IS NULL;$/)
    assert.equal(ui.app.state.grid?.rowCount, count)
  })

  test("writes a number without quotes, and adds to the conditions there are", async () => {
    const ui = await openOrders()
    goTo(ui, status, "paid")
    await press(ui, "f")
    goTo(ui, 0)
    const id = valuesOf(ui, 0)[0]
    await press(ui, "f")
    assert.equal(sqlOf(ui), `SELECT * FROM public.orders\nWHERE status = 'paid'\n  AND id = ${id};`)
    assert.deepEqual(chips(ui), ["status = 'paid'", `id = ${id}`])
    assert.equal(ui.app.state.grid?.rowCount, 1)
  })

  test("on the same value again changes nothing", async () => {
    const ui = await openOrders()
    goTo(ui, status, "paid")
    await press(ui, "f")
    const [sql, count] = [sqlOf(ui), ran(ui)]
    await press(ui, "f")
    assert.deepEqual([sqlOf(ui), ran(ui)], [sql, count])
    assert.deepEqual(messages(ui), ["The rows are already filtered by this value."])
  })

  test("takes the value of the server on a cell with a queued one", async () => {
    const ui = await openOrders()
    goTo(ui, total)
    const [value] = valuesOf(ui, total)
    await press(ui, "i", "ctrl+u")
    ui.terminal.type("1.00")
    await press(ui, "enter")
    assert.match(ui.screen(), /~ ◻ +1064 .* 1\.00 /)
    goTo(ui, total)
    await press(ui, "f")
    assert.equal(sqlOf(ui), `SELECT * FROM public.orders\nWHERE total = ${value};`)
    // The row is still there, with its queued value.
    assert.match(ui.screen(), /~ ◻ +1064 .* 1\.00 /)
  })

  test("compares the text of a type that has no equality", async () => {
    const ui = await connect()
    ui.services.shop.respond("select j", {
      fields: [computedField("My j", 114)],
      rows: [[`{"it's": 1}`]],
    })
    await run(ui, "select j")
    await press(ui, "f")
    assert.equal(sqlOf(ui), `SELECT * FROM (select j) AS q\nWHERE "My j"::text = '{"it''s": 1}'`)
  })

  test("says when there is no value, or one too long", async () => {
    const ui = await connect()
    const fields = [computedField("note")]
    ui.services.shop.respond("select none", { fields, rows: [] })
    ui.services.shop.respond("select long", { fields, rows: [["x".repeat(longestValue + 1)]] })
    await run(ui, "select none")
    await press(ui, "f")
    assert.equal(messages(ui).at(-1), "There is no value to filter by.")
    await run(ui, "select long")
    await press(ui, "f")
    assert.match(messages(ui).at(-1) ?? "", /too long to filter by\. Write a condition with :where/)
    assert.equal(sqlOf(ui), "select long")
  })
})

describe("X", () => {
  test("gives back the statement there was, and all its rows", async () => {
    const ui = await openOrders()
    goTo(ui, status, "paid")
    await press(ui, "f")
    goTo(ui, total)
    await press(ui, "s")
    await press(ui, "X")
    assert.equal(sqlOf(ui), orders)
    assert.equal(ui.app.state.grid?.rowCount, 64)
    assert.equal(ui.app.state.grid?.column, total)
    await press(ui, "X")
    assert.deepEqual(messages(ui), ["There is no filter and no sort to clear."])
  })

  test("keeps the condition and the sort that were typed, until it is pressed again", async () => {
    const ui = await connect()
    const typed = "select * from orders where total > 100 order by id"
    await run(ui, typed)
    goTo(ui, status, "paid")
    await press(ui, "f")
    goTo(ui, 0)
    await press(ui, "s")
    assert.equal(
      sqlOf(ui),
      "select * from orders where total > 100\n  AND status = 'paid' order by id DESC",
    )
    await press(ui, "X")
    assert.equal(sqlOf(ui), typed)
    assert.deepEqual(chips(ui), ["total > 100", "id ▲"])
    await press(ui, "X")
    assert.equal(sqlOf(ui), "select * from orders")
  })

  test("works on a statement that the server refused", async () => {
    const ui = await openOrders()
    await command(ui, "where nope = 1")
    assert.match(messages(ui).at(0) ?? "", /column "nope" does not exist/)
    assert.equal(sqlOf(ui), "SELECT * FROM public.orders\nWHERE nope = 1;")
    // The rows are still those of the statement before.
    assert.deepEqual(chips(ui), [])
    await press(ui, "X")
    assert.equal(sqlOf(ui), orders)
    assert.equal(ui.app.state.grid?.rowCount, 64)
  })
})

describe(":where", () => {
  test("adds a condition, from any panel", async () => {
    const ui = await openOrders()
    await command(ui, "where total > 400 or status = 'paid'")
    ui.update((state) => focusPanel(state, "schema"))
    await command(ui, "where id < 1060")
    assert.equal(
      sqlOf(ui),
      "SELECT * FROM public.orders\nWHERE (total > 400 or status = 'paid')\n  AND id < 1060;",
    )
    assert.deepEqual(chips(ui), ["total > 400 or status = 'paid'", "id < 1060"])
    assert.equal(ui.app.state.focus, "schema")
    assert.deepEqual(messages(ui), [])
  })

  test("refuses what is not a condition, and leaves the text", async () => {
    const ui = await openOrders()
    const count = ran(ui)
    for (const wrong of ["total > 1 and", "a; b", "a order by b"]) {
      await command(ui, `where ${wrong}`)
    }
    assert.match(messages(ui).at(0) ?? "", /^This is not a complete condition\./)
    assert.deepEqual([sqlOf(ui), ran(ui)], [orders, count])
  })

  test("is about the statement under the cursor when nothing was run", async () => {
    const ui = await connect()
    ui.update((state) => {
      openObject(state, { kind: "query", title: "scratch" }, "select 1;\nselect * from orders;")
      state.editor.vim.moveTo({ line: 1, column: 3 })
    })
    await command(ui, "where status = 'paid'")
    assert.equal(sqlOf(ui), "select 1;\nselect * from orders\nWHERE status = 'paid';")
    assert.ok(valuesOf(ui, status).every((value) => value === "paid"))
  })

  test("says when there is no query to filter", async () => {
    const ui = await connect()
    await command(ui, "where a = 1")
    assert.match(messages(ui).at(-1) ?? "", /^There is no statement to filter\./)
    ui.update((state) => {
      openObject(state, { kind: "query", title: "scratch" }, "delete from orders")
    })
    await command(ui, "where a = 1")
    assert.match(messages(ui).at(-1) ?? "", /^Only the rows of a single query can be filtered/)
    assert.equal(sqlOf(ui), "delete from orders")
  })

  test("with a parameter asks for its value, which the next keys keep", async () => {
    const ui = await openOrders()
    await command(ui, "where total > :least")
    assert.match(ui.screen(), /Parameter/)
    ui.terminal.type("400")
    await press(ui, "enter")
    const count = ui.app.state.grid?.rowCount ?? 0
    assert.ok(count > 0 && count < 64)
    goTo(ui, total)
    await press(ui, "s")
    assert.deepEqual(ui.app.state.dialogs, [])
    assert.equal(ui.app.state.grid?.rowCount, count)
    assert.deepEqual(chips(ui), ["total > :least", "total ▲"])
  })
})

describe("the SQL panel", () => {
  test("undoes each change in one step, and does it again", async () => {
    const ui = await openOrders()
    goTo(ui, status, "paid")
    await press(ui, "f")
    const filtered = sqlOf(ui)
    await press(ui, "s")
    const sorted = sqlOf(ui)
    ui.update((state) => focusPanel(state, "sql"))
    ui.press("u")
    assert.equal(sqlOf(ui), filtered)
    ui.press("u")
    assert.equal(sqlOf(ui), orders)
    ui.press("ctrl+r", "ctrl+r")
    assert.equal(sqlOf(ui), sorted)
  })

  test("keeps the statements and the comments around the one that changes", async () => {
    const ui = await connect()
    await run(ui, "select * from orders; -- mine\nselect 2;")
    goTo(ui, total)
    await press(ui, "s")
    assert.equal(sqlOf(ui), "select * from orders\nORDER BY total; -- mine\nselect 2;")
  })

  test("keeps the filters of each buffer, and what X gives back there", async () => {
    const ui = await openOrders()
    await press(ui, "s")
    const sorted = sqlOf(ui)
    assert.deepEqual(chips(ui), ["id ▲"])
    // The same statement, which the user wrote sorted here.
    await run(ui, sorted)
    ui.update((state) => state.editor.vim.replaceText("select * from customers"))
    ui.update((state) => focusPanel(state, "sql"))
    await press(ui, "enter")
    assert.deepEqual(chips(ui), [])
    ui.press("ctrl+o")
    assert.deepEqual([sqlOf(ui), chips(ui)], [sorted, ["id ▲"]])
    ui.update((state) => focusPanel(state, "results"))
    await press(ui, "X")
    assert.deepEqual([sqlOf(ui), chips(ui)], [orders, []])
  })

  test("gets the filters of a run that ends behind another buffer", async () => {
    const ui = await openOrders()
    goTo(ui, total)
    const connection = ui.services.connections.current
    connection?.pause()
    ui.press("s")
    await wait(ui)
    ui.update((state) => openObject(state, { kind: "query", title: "scratch" }, "select 1"))
    connection?.resume()
    await ui.settle()
    assert.deepEqual(chips(ui), [])
    const column = () => ui.app.state.grid?.column ?? null
    assert.equal(column(), null)
    ui.press("ctrl+o")
    assert.deepEqual(chips(ui), ["total ▲"])
    // The cursor stays on its column, as it does without another buffer.
    assert.equal(column(), total)
  })

  test("goes with the connection when only the filters of its table changed", async () => {
    const ui = await openOrders()
    await press(ui, "s")
    ui.update(() => openTable(ui.app, { schema: "public", name: "customers" }))
    await ui.settle()
    ui.update((state) => state.editor.vim.replaceText(`-- mine\n${sqlOf(ui)}`))
    ui.update((state) => openObject(state, { kind: "query", title: "scratch" }, "select 1"))
    ui.press("g", "1", "x")
    await ui.settle()
    // The one that was typed in stays, as a scratch query.
    assert.equal(ui.app.state.buffers.list.length, 2)
    ui.press("ctrl+o")
    assert.match(sqlOf(ui), /^-- mine/)
    assert.equal(ui.app.state.open, null)
  })

  test("must still have the statement of the rows", async () => {
    const ui = await openOrders()
    ui.update((state) => state.editor.vim.replaceText("select 2"))
    const count = ran(ui)
    for (const key of ["s", "f", "X"]) {
      ui.update((state) => {
        state.notifications = []
      })
      await press(ui, key)
      assert.match(messages(ui).at(-1) ?? "", /^The SQL panel no longer has the statement/, key)
    }
    assert.deepEqual([sqlOf(ui), ran(ui)], ["select 2", count])
  })

  test("does not take a statement filtered before for that of the rows", async () => {
    const ui = await connect()
    await run(ui, "select * from orders;\nselect * from customers;")
    await press(ui, "s")
    const edit = (text: string) =>
      ui.update((state) => {
        state.editor.vim.replaceText(text)
        state.editor.vim.moveTo(state.editor.vim.buffer.end)
        focusPanel(state, "sql")
      })
    const sorted = "select * from orders\nORDER BY id;"
    edit(`${sorted}\nselect * from customers;`)
    await press(ui, "enter")
    edit(`${sorted}\nselect 2;`)
    ui.update((state) => focusPanel(state, "results"))
    await press(ui, "s")
    assert.equal(sqlOf(ui), `${sorted}\nselect 2;`)
    assert.match(messages(ui).at(-1) ?? "", /^The SQL panel no longer has the statement/)
  })

  test("does not change while a statement runs", async () => {
    const ui = await openOrders()
    ui.services.connections.current?.pause()
    ui.press("s")
    await wait(ui)
    const sql = sqlOf(ui)
    ui.press("s", "f", "X")
    assert.equal(sqlOf(ui), sql)
    assert.deepEqual(messages(ui), [
      "A statement is still running. Cancel it first, or wait for it to end.",
    ])
    ui.services.connections.current?.resume()
    await ui.settle()
    assert.deepEqual(chips(ui), ["id ▲"])
  })
})

test("the widths and the hidden columns stay, and the chips leave room for the rows", async () => {
  const ui = await openOrders(80, 24)
  goTo(ui, 1)
  await press(ui, "z", "c")
  await press(ui, "s")
  assert.equal(ui.app.state.grid?.hiddenCount, 1)
  assert.match(ui.screen(), /│ {2}status ▲ /)
  ui.terminal.resize(80, 16)
  ui.terminal.settle()
  assert.match(ui.screen(), /◻ +10\d\d /)
})

for (const [columns, rows] of [
  [80, 24],
  [160, 50],
] as const) {
  test(`the mouse points at the rows below the filters at ${columns}x${rows}`, async () => {
    const ui = await openOrders(columns, rows)
    goTo(ui, status, "refunded")
    await press(ui, "f")
    assert.equal(chips(ui).length, 1)
    const { grid } = ui.app.state
    const second = grid?.rowAt(1)?.[0] ?? ""
    const place = ui.terminal.find(` ${second} `)
    assert.ok(place, ui.screen())
    ui.terminal.click(place.x + 1, place.y)
    assert.deepEqual([grid?.row, grid?.column], [1, 0])
    // The filters are above the header, which is above the first row.
    ui.terminal.click(place.x + 1, place.y - 3)
    assert.deepEqual([grid?.row, grid?.column], [1, 0])
    const box = ui.terminal.find("◻")
    assert.equal(box?.y, place.y - 2)
    ui.terminal.click(box.x, place.y)
    assert.equal(grid?.selectedCount, 1)
  })
}
