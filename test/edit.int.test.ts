// Edits cells of a copy of the seed in the grid, through the real services.
import assert from "node:assert/strict"
import { writeFileSync } from "node:fs"
import { describe, test } from "node:test"
import { focusPanel, openObject } from "../src/ui/actions.ts"
import type { CellSuggestion } from "../src/ui/cell-editor/suggestions.ts"
import { createTestDatabase } from "./helpers/db.ts"
import { createTestProject, type TestInterface } from "./helpers/interface.ts"

const db = createTestDatabase()
const { hostname, port } = new URL(db.url())
const profile = (name: string, readOnly: boolean) =>
  `[profiles.${name}]\nhost = "${hostname}"\nport = ${port}\ndatabase = "${db.name}"\nuser = "postuisql"\nread_only = ${readOnly}\n`
const project = createTestProject(profile("a-writer", false) + profile("b-reader", true))
// The password of each role of the development server is its name.
writeFileSync(project.pgpass, `${hostname}:${port}:*:postuisql:postuisql\n`, { mode: 0o600 })

/** Moves the cursor of the grid to a column. */
async function goTo(ui: TestInterface, name: string): Promise<void> {
  const { grid } = ui.app.state
  assert.ok(grid !== null, ui.screen())
  grid.goToColumn(grid.columns.findIndex((column) => column.name === name))
  ui.app.redraw()
  await ui.settle()
}

/** The interface on the rows of a statement that ran, with the cursor on a column of the first. */
async function openRows(sql: string, column: string, readOnly = false): Promise<TestInterface> {
  const ui = await project.open({ columns: 160, rows: 50 })
  await ui.press(...(readOnly ? ["j", "enter"] : ["enter"]))
  assert.equal(ui.app.state.profile?.readOnly, readOnly)
  const { state } = ui.app
  openObject(state, { kind: "query", title: "scratch" }, sql)
  focusPanel(state, "sql")
  await ui.press("enter")
  focusPanel(state, "results")
  await goTo(ui, column)
  state.notifications = []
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

/** Waits until the rows of the search are listed in the cell. */
async function suggested(ui: TestInterface): Promise<readonly CellSuggestion[]> {
  const limit = Date.now() + 60_000
  for (;;) {
    await ui.settle()
    const { cellEditor } = ui.app.state
    assert.ok(cellEditor !== null, ui.screen())
    if (cellEditor.suggestions.items.length > 0) {
      return cellEditor.suggestions.items
    }
    assert.ok(Date.now() < limit, ui.screen())
    await new Promise<void>((resolve) => setTimeout(resolve, 20))
  }
}

test("typing a part of a name lists the customers that match, and puts the id of one", async (t) => {
  const ui = await openRows("select * from public.orders where id = 42", "customer_id")
  t.after(ui.finish)
  await ui.press("i")
  await retype(ui, "zoë lov")
  const items = await suggested(ui)
  const expected = db.psql(
    "select id, name from public.customers where name ilike '%zoë lov%' order by id limit 50",
  )
  assert.equal(items.map(({ text, detail }) => `${text}|${detail}`).join("\n"), expected)
  const chosen = items[1]?.text ?? ""
  assert.match(ui.screen(), new RegExp(`│ ${chosen} +Zoë Lovelace │`))
  await ui.press("ctrl+n", "tab")
  assert.equal(ui.app.state.cellEditor?.text, chosen)
  await ui.press("enter")
  const [change] = ui.app.state.queue.changes
  assert.ok(change?.kind === "update")
  assert.deepEqual(
    change.edits.map(({ column, to }) => [column, to]),
    [["customer_id", { kind: "value", value: chosen }]],
  )
})

test("editing an enum lists its labels, and now() is the time the changes are applied", async (t) => {
  const ui = await openRows("select * from public.orders where id = 43", "status")
  t.after(ui.finish)
  await ui.press("i")
  const items = await suggested(ui)
  assert.equal(
    items
      .filter(({ kind }) => kind === "value")
      .map(({ text }) => text)
      .join("\n"),
    db.psql("select unnest(enum_range(null::public.order_status))"),
  )
  await ui.press("escape")
  await goTo(ui, "shipped_at")
  await ui.press("i")
  await retype(ui, "now")
  await ui.press("ctrl+n", "enter")
  assert.equal(ui.app.state.queue.changes.length, 1)
  ui.terminal.press(":")
  ui.terminal.type("w")
  await ui.press("enter")
  assert.notEqual(ui.app.state.review, null, ui.screen())
  await ui.press("enter")
  assert.deepEqual(ui.app.state.queue.changes, [], ui.screen())
  const recent =
    "select now() - shipped_at < interval '10 minutes' from public.orders where id = 43"
  assert.equal(db.psql(recent), "t")
})

test("a table opened from the Schema panel is edited, and R keeps the queued value", async (t) => {
  const read = "select md5(string_agg(o::text, ',' order by id)) from public.orders o"
  const before = db.psql(read)
  const ui = await project.open({ columns: 160, rows: 50 })
  t.after(ui.finish)
  await ui.press("enter", "g", "2")
  ui.terminal.press("/")
  ui.terminal.type("orders")
  await ui.press("enter", "enter")
  const { state } = ui.app
  assert.notEqual(state.open, null, ui.screen())
  assert.deepEqual(state.open, { kind: "table", relation: { schema: "public", name: "orders" } })
  assert.equal(state.focus, "results")
  await goTo(ui, "currency")
  const id = state.grid?.rowAt(0)?.[0]
  await ui.press("i")
  await retype(ui, "CHF")
  await ui.press("enter")
  const marked = new RegExp(`~ ◻ +${id} .* CHF `)
  assert.match(ui.screen(), marked)
  // The statement runs again: the server still has the old value, and the queue the new one.
  await ui.press("R")
  assert.match(ui.screen(), marked)
  assert.notEqual(state.grid?.rowAt(0)?.[state.grid.column], "CHF")
  await ui.press("i")
  assert.equal(state.cellEditor?.text, "CHF")
  await ui.press("escape", "u")
  assert.doesNotMatch(ui.screen(), /~ ◻/)
  assert.equal(db.psql(read), before)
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

test("every value can be confirmed over the panels without a change", async (t) => {
  const ui = await openRows("select * from public.type_samples order by id", "id")
  t.after(ui.finish)
  const { state } = ui.app
  const { grid } = state
  assert.ok(grid)
  const refused: string[] = []
  const rows = Number(db.psql("select count(*) from public.type_samples"))
  for (let row = 0; row < rows; row++) {
    for (const [column, { name }] of grid.columns.entries()) {
      grid.goToRow(row)
      grid.goToColumn(column)
      ui.terminal.press("E")
      if (state.valueEditor === null) {
        refused.push(name)
        continue
      }
      // Laid out again and edited, so that the text is read, then queued as the same value.
      if (["a_json", "a_jsonb", "some_texts", "some_integers"].includes(name)) {
        ui.terminal.press("i")
        ui.terminal.type(state.valueEditor.special === null ? " " : "")
      }
      ui.terminal.press("ctrl+s")
      assert.equal(state.valueEditor, null, `${row} ${name}: ${ui.screen()}`)
    }
  }
  // The only text that mixes the line breaks of Windows and Unix.
  assert.deepEqual(refused, ["a_text"])
  assert.deepEqual(state.queue.changes, [])
})

test("JSON, a text and an array edited over the panels are written as they were typed", async (t) => {
  const row = "from public.type_samples where id = 4"
  const ui = await openRows(`select * ${row}`, "a_jsonb")
  t.after(ui.finish)
  const { state } = ui.app
  await ui.press("enter", "j", "A")
  ui.terminal.type('\n"added": {"b": "é \\u00e9", "a": 1.50},')
  await ui.press("escape", ":")
  ui.terminal.type("w")
  await ui.press("enter")
  await goTo(ui, "a_text")
  await ui.press("enter", "d", "d", "i")
  ui.terminal.type("  two\nlines ")
  await ui.press("ctrl+s")
  await goTo(ui, "some_texts")
  await ui.press("enter", "j", "O")
  ui.terminal.type('"x, y",')
  await ui.press("ctrl+s")
  const [change] = state.queue.changes
  assert.ok(change?.kind === "update", ui.screen())
  assert.deepEqual(
    change.edits.map(({ column, to }) => [column, to.kind === "value" ? to.value : null]),
    [
      [
        "a_jsonb",
        '{"n":9007199254740993,"added":{"b":"é \\u00e9","a":1.50},"deep":{"deep":{"deep":[[[1]]]}}}',
      ],
      ["a_text", "  two\nlines "],
      ["some_texts", '{"x, y",NULL,"NULL","","a b","c,d","e\\"f","g\\\\h"}'],
    ],
  )

  focusPanel(state, "changes")
  await ui.press("a")
  await ui.press("enter")
  assert.deepEqual(state.queue.changes, [])
  assert.equal(
    db.psql(`select a_jsonb->'added', a_jsonb->>'n', to_json(a_text), some_texts[1] ${row}`),
    '{"a": 1.50, "b": "é é"}|9007199254740993|"  two\\nlines "|x, y',
  )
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
