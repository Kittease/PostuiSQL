// The filter builder: what it lists, asks and writes in the SQL panel.
import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { openUiTest, type UiTest } from "../../../test/helpers/ui.ts"
import { computedField, createFakeServices } from "../../core/fakes/index.ts"
import { focusPanel, openObject } from "../actions.ts"
import { focusedField, openedDialog } from "../components/dialog.ts"
import { openTable } from "../open-table.ts"

// Update the snapshots with: node --test --test-update-snapshots src/ui/filter/builder.test.ts
const asText = { serializers: [(value: string) => value] }

const orders = "SELECT * FROM public.orders;"

const sqlOf = (ui: UiTest) => ui.app.state.editor.vim.buffer.text
const messages = (ui: UiTest) => ui.app.state.notifications.map(({ message }) => message)
const ran = (ui: UiTest) => ui.services.connections.current?.statements.length ?? 0
/** The conditions of the builder, as it lists them. */
const listed = (ui: UiTest) =>
  ui.app.state.filterBuilder?.list.items.map(({ label }) => label) ?? null

/** Presses keys, and waits for what each one started. */
async function press(ui: UiTest, ...keys: string[]): Promise<void> {
  for (const key of keys) {
    ui.press(key)
    await ui.settle()
  }
}

/** Types in place of the text of a field. */
function retype(ui: UiTest, text: string): void {
  ui.press("ctrl+u")
  ui.terminal.type(text)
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

/** Runs a statement from the SQL panel, then goes to the rows. */
async function run(ui: UiTest, sql: string): Promise<void> {
  ui.update((state) => {
    openObject(state, { kind: "query", title: "scratch" }, sql)
    focusPanel(state, "sql")
  })
  await press(ui, "enter")
  ui.update((state) => focusPanel(state, "results"))
}

/** The operators that the form offers. */
function offered(ui: UiTest): string[] {
  const dialog = openedDialog(ui.app.state)
  assert.ok(dialog?.kind === "form", ui.screen())
  return dialog.fields[0]?.options.map(({ value }) => value) ?? []
}

/** Picks a column in the list that is open, by searching for its name. */
async function pick(ui: UiTest, column: string): Promise<void> {
  ui.press("/")
  ui.terminal.type(column)
  await press(ui, "enter")
  await press(ui, "enter")
}

/** Picks an operator in the form that is open. */
function operator(ui: UiTest, wanted: string): void {
  const at = offered(ui).indexOf(wanted)
  assert.ok(at >= 0, wanted)
  for (let step = 0; step < at; step++) {
    ui.press("l")
  }
}

/** Adds a condition in the builder. */
async function add(ui: UiTest, column: string, wanted: string, value?: string): Promise<void> {
  await press(ui, "a")
  await pick(ui, column)
  operator(ui, wanted)
  if (value !== undefined) {
    ui.press("tab")
    ui.terminal.type(value)
  }
  await press(ui, "enter")
}

for (const [columns, rows] of [
  [80, 24],
  [160, 50],
] as const) {
  test(`three conditions are added, applied and shown again, at ${columns}x${rows}`, async (t) => {
    const ui = await openOrders(columns, rows)
    await press(ui, "F")
    assert.deepEqual(listed(ui), [])
    t.assert.snapshot(ui.screen(), asText)
    await press(ui, "a")
    t.assert.snapshot(ui.screen(), asText)
    await pick(ui, "status")
    operator(ui, "IN")
    ui.press("tab")
    ui.terminal.type("paid, shipped")
    t.assert.snapshot(ui.screen(), asText)
    await press(ui, "enter")
    await add(ui, "total", ">=", "100")
    await add(ui, "id", "<", "1060")
    assert.deepEqual(listed(ui), ["status IN ('paid', 'shipped')", "total >= 100", "id < 1060"])
    assert.equal(sqlOf(ui), orders)
    t.assert.snapshot(ui.screen(), asText)
    await press(ui, "enter")
    assert.equal(
      sqlOf(ui),
      "SELECT * FROM public.orders\nWHERE status IN ('paid', 'shipped')\n  AND total >= 100\n  AND id < 1060;",
    )
    assert.deepEqual(messages(ui), [])
    const { grid } = ui.app.state
    const count = grid?.rowCount ?? 0
    assert.ok(count > 0 && count < 64)
    for (let row = 0; row < count; row++) {
      const [id, , status, total] = grid?.rowAt(row) ?? []
      assert.ok(status === "paid" || status === "shipped")
      assert.ok(Number(total) >= 100 && Number(id) < 1060)
    }

    await press(ui, "F")
    assert.deepEqual(listed(ui), ["status IN ('paid', 'shipped')", "total >= 100", "id < 1060"])
  })
}

describe("the form", () => {
  test("starts on the column under the cursor, with the operators of its type", async () => {
    const ui = await openOrders()
    ui.update(({ grid }) => grid?.goToColumn(3))
    await press(ui, "F", "a", "enter")
    assert.match(ui.screen(), /Filter by total/)
    assert.deepEqual(offered(ui), ["=", "<>", "<", "<=", ">", ">=", "IN", "IS NULL", "IS NOT NULL"])
    await press(ui, "escape")
    assert.deepEqual(listed(ui), [])
  })

  test("refuses a value that is not of the type, or that is missing", async () => {
    const ui = await openOrders()
    await press(ui, "F", "a")
    await pick(ui, "total")
    await press(ui, "enter")
    assert.match(ui.screen(), /This cannot be empty\./)
    assert.equal(focusedField(openedDialog(ui.app.state))?.name, "value")
    ui.terminal.type("a lot")
    await press(ui, "enter")
    assert.match(ui.screen(), /"a lot" is not a valid numeric/)
    retype(ui, "12.5")
    await press(ui, "enter")
    assert.deepEqual(listed(ui), ["total = 12.5"])
  })

  test("needs no value for IS NULL", async () => {
    const ui = await openOrders()
    await press(ui, "F")
    await add(ui, "shipped_at", "IS NULL")
    await press(ui, "enter")
    assert.equal(sqlOf(ui), "SELECT * FROM public.orders\nWHERE shipped_at IS NULL;")
  })

  test("offers true and false for a boolean, and only NULL for json", async () => {
    const ui = await connect()
    ui.services.shop.respond("select b", {
      fields: [computedField("ok", 16), computedField("j", 114)],
      rows: [["t", "{}"]],
    })
    await run(ui, "select b")
    await press(ui, "F", "a")
    await pick(ui, "j")
    assert.deepEqual(offered(ui), ["IS NULL", "IS NOT NULL"])
    assert.match(ui.screen(), /cannot compare the type json/)
    await press(ui, "escape", "a")
    await pick(ui, "ok")
    ui.press("tab", "l")
    await press(ui, "enter")
    assert.deepEqual(listed(ui), ["ok = false"])
  })

  test("names the engine that cannot compare a type", async () => {
    const ui = await connect(160, 50)
    ui.services.shop.respond("select j", { fields: [computedField("j", 114)], rows: [["{}"]] })
    await run(ui, "select j")
    await press(ui, "F", "a")
    await pick(ui, "j")
    const text = ui.screen().replace(/[│\s]+/g, " ")
    assert.match(
      text,
      /PostgreSQL cannot compare the type json\. Write other conditions with :where\./,
    )
  })
})

describe("a condition of the statement", () => {
  const typed = "select * from orders where status='paid' and (total > 100 or id = 1) and id<1060"

  test("is changed, and the text of the others stays", async () => {
    const ui = await connect()
    await run(ui, typed)
    await press(ui, "F")
    assert.deepEqual(listed(ui), ["status='paid'", "total > 100 or id = 1", "id<1060"])
    await press(ui, "G", "e")
    // The cursor is on the value, which is the part that changes most.
    assert.equal(focusedField(openedDialog(ui.app.state))?.value, "1060")
    retype(ui, "1050")
    await press(ui, "enter", "enter")
    assert.equal(
      sqlOf(ui),
      "select * from orders where status='paid' and (total > 100 or id = 1) and id < 1050",
    )
    // X still gives back what was typed.
    await press(ui, "X")
    assert.equal(sqlOf(ui), typed)
  })

  test("that is not a simple one is changed as SQL", async () => {
    const ui = await connect()
    await run(ui, typed)
    await press(ui, "F", "j", "c")
    assert.match(messages(ui).at(-1) ?? "", /^This condition is written in SQL/)
    await press(ui, "e")
    assert.match(ui.screen(), /Condition in SQL/)
    retype(ui, "total > 100 or")
    await press(ui, "enter")
    assert.match(ui.screen(), /This is not a complete condition/)
    retype(ui, "total > 200 or id = 2")
    await press(ui, "enter", "enter")
    assert.equal(
      sqlOf(ui),
      "select * from orders where status='paid' and (total > 200 or id = 2) and id<1060",
    )
  })

  test("goes to another column, with its operator and its value", async () => {
    const ui = await connect()
    await run(ui, typed)
    await press(ui, "F", "G", "c")
    await pick(ui, "customer_id")
    await press(ui, "enter", "enter")
    assert.match(sqlOf(ui), / and customer_id < 1060$/)
  })

  test("is removed, or several with a count", async () => {
    const ui = await connect()
    await run(ui, typed)
    await press(ui, "F", "j", "d", "d")
    assert.deepEqual(listed(ui), ["status='paid'", "id<1060"])
    await press(ui, "g", "g", "5", "d", "d")
    assert.deepEqual(listed(ui), [])
    await press(ui, "enter")
    assert.equal(sqlOf(ui), "select * from orders")
  })

  test("on a column that the rows do not have can be changed too", async () => {
    const ui = await connect()
    await run(ui, "select id from orders where status = 'paid'")
    await press(ui, "F", "e")
    assert.ok(offered(ui).includes("LIKE"))
    retype(ui, "pending")
    await press(ui, "enter", "enter")
    assert.equal(sqlOf(ui), "select id from orders where status = 'pending'")
  })
})

describe("the list", () => {
  test("changes nothing when it is closed, or accepted as it was", async () => {
    const ui = await openOrders()
    const count = ran(ui)
    await press(ui, "F")
    await add(ui, "id", "=", "1001")
    await press(ui, "escape")
    assert.equal(listed(ui), null)
    await press(ui, "F")
    assert.deepEqual(listed(ui), [])
    await press(ui, "enter")
    assert.deepEqual(messages(ui), ["The conditions did not change."])
    assert.deepEqual([sqlOf(ui), ran(ui)], [orders, count])
  })

  test("keeps a condition as it is written when its form is accepted as it was", async () => {
    const ui = await connect()
    const sql = "select * from orders where id<1060"
    await run(ui, sql)
    await press(ui, "F", "e", "enter", "enter")
    assert.equal(sqlOf(ui), sql)
    assert.equal(messages(ui).at(-1), "The conditions did not change.")
  })

  test("is not applied by a key read with the one that answers the form", async () => {
    const ui = await openOrders()
    await press(ui, "F", "a")
    await pick(ui, "id")
    ui.press("tab")
    ui.terminal.type("1001")
    ui.press("enter", "enter")
    await ui.settle()
    assert.deepEqual(listed(ui), ["id = 1001"])
    assert.equal(sqlOf(ui), orders)
  })

  test("wraps a query with a LIMIT", async () => {
    const ui = await connect()
    await run(ui, "select id, total from orders limit 5")
    await press(ui, "F")
    await add(ui, "total", ">", "0")
    await press(ui, "enter")
    assert.equal(
      sqlOf(ui),
      "SELECT * FROM (select id, total from orders limit 5) AS q\nWHERE total > 0",
    )
  })

  test("has what the server refused, to correct it", async () => {
    const ui = await openOrders()
    ui.press(":")
    ui.terminal.type("where nope = 1")
    await press(ui, "enter")
    ui.update((state) => focusPanel(state, "results"))
    await press(ui, "F")
    assert.deepEqual(listed(ui), ["nope = 1"])
    await press(ui, "d", "d", "enter")
    assert.equal(sqlOf(ui), orders)
  })

  test("does not open without the statement of the rows", async () => {
    const ui = await openOrders()
    ui.update((state) => state.editor.vim.replaceText("select 2"))
    await press(ui, "F")
    assert.equal(listed(ui), null)
    assert.match(messages(ui).at(-1) ?? "", /^The SQL panel no longer has the statement/)
  })

  test("closes with the connection", async () => {
    const ui = await openOrders()
    await press(ui, "F")
    ui.update(({ session }) => {
      for (const follower of session.followers) {
        follower()
      }
    })
    assert.equal(listed(ui), null)
  })

  test("says so when no column can be named", async () => {
    const ui = await connect()
    ui.services.shop.respond("select a, a", {
      fields: [computedField("a"), computedField("a")],
      rows: [["1", "2"]],
    })
    await run(ui, "select a, a")
    await press(ui, "F", "a")
    assert.match(messages(ui).at(-1) ?? "", /^No column of the rows has a name of its own/)
  })
})

test("another buffer closes the builder, whose conditions are not for its rows", async () => {
  const ui = await openOrders()
  await press(ui, "F")
  assert.notEqual(ui.app.state.filterBuilder, null)
  ui.update((state) => openObject(state, { kind: "query", title: "scratch" }, "select 1"))
  assert.equal(ui.app.state.filterBuilder, null)
})
