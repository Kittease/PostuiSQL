import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { openUiTest, type UiTest } from "../../../test/helpers/ui.ts"
import {
  createFakeServices,
  type FakeServices,
  fakeColumn,
  fakeTable,
} from "../../core/fakes/index.ts"
import { type ForeignKey, PgError, type RelationRef, type Row } from "../../core/index.ts"
import { focusPanel, openObject } from "../actions.ts"
import { bufferTitles } from "../buffers/titles.ts"
import { openedDialog } from "../components/dialog.ts"
import { openTable } from "../open-table.ts"

// Update the snapshots with: node --test --test-update-snapshots src/ui/follow/follow.test.ts
const asText = { serializers: [(value: string) => value] }

const orders = { schema: "public", name: "orders" }

/** A foreign key between tables of `public`. */
function reference(from: string, columns: string[], to: string, others: string[]): ForeignKey {
  return {
    name: `${from}_${columns.join("_")}_fkey`,
    from: { schema: "public", name: from },
    columns,
    to: { schema: "public", name: to },
    referencedColumns: others,
    onUpdate: "no-action",
    onDelete: "no-action",
  }
}

/** The shop, with categories that have a parent, and places known by two columns. */
function withMoreTables(): FakeServices {
  const services = createFakeServices()
  const { shop } = services
  const add = (oid: number, name: string, columns: string[], key: string[], rows: Row[]) =>
    shop.tables.push(
      fakeTable({
        oid,
        name,
        primaryKey: key,
        columns: columns.map((column) => fakeColumn(column, "bigint", { nullable: true })),
        rows,
      }),
    )
  add(
    17000,
    "categories",
    ["id", "parent_id"],
    ["id"],
    [
      ["1", null],
      ["2", "1"],
      ["3", "2"],
      ["4", "2"],
      ["5", "5"],
    ],
  )
  add(
    17010,
    "places",
    ["shelf", "slot"],
    ["shelf", "slot"],
    [
      ["1", "1"],
      ["1", "2"],
      ["2", "2"],
    ],
  )
  add(
    17020,
    "boxes",
    ["id", "shelf", "slot"],
    ["id"],
    [
      ["1", "1", "2"],
      ["2", "1", null],
      ["3", "2", "2"],
      ["4", "1", "2"],
    ],
  )
  shop.foreignKeys.push(
    reference("categories", ["parent_id"], "categories", ["id"]),
    reference("boxes", ["shelf", "slot"], "places", ["shelf", "slot"]),
  )
  return services
}

async function open(
  name: string,
  { columns = 80, rows = 24, services = withMoreTables() } = {},
): Promise<UiTest> {
  const ui = openUiTest({ columns, rows, services })
  await ui.settle()
  await press(ui, "enter")
  await show(ui, { schema: "public", name })
  return ui
}

async function show(ui: UiTest, relation: RelationRef): Promise<void> {
  ui.update(() => openTable(ui.app, relation))
  await ui.settle()
}

async function press(ui: UiTest, ...keys: string[]): Promise<void> {
  ui.press(...keys)
  await ui.settle()
}

async function runQuery(ui: UiTest, sql: string): Promise<void> {
  ui.update((state) => {
    openObject(state, { kind: "query", title: "scratch" }, sql)
    focusPanel(state, "sql")
  })
  await press(ui, "enter")
  ui.update((state) => focusPanel(state, "results"))
}

const titles = (ui: UiTest) => bufferTitles(ui.app.state)
const textOf = (ui: UiTest) => ui.app.state.editor.vim.buffer.text
const lastMessage = (ui: UiTest) => ui.app.state.notifications.at(-1)?.message ?? ""
const cell = ({ app }: UiTest) => [app.state.grid?.row, app.state.grid?.column]
const statements = (ui: UiTest) => ui.services.connections.current?.statements ?? []

/** The values of the row under the cursor. */
const current = ({ app }: UiTest) => app.state.grid?.rowAt(app.state.grid.row) ?? []

/** The rows on the screen, by their first column. */
function ids({ app }: UiTest): (string | null | undefined)[] {
  const { grid } = app.state
  return Array.from({ length: grid?.rowCount ?? 0 }, (_, index) => grid?.rowAt(index)?.[0])
}

function choices(ui: UiTest): string[] {
  const dialog = openedDialog(ui.app.state)
  return dialog?.kind === "select" ? dialog.list.items.map(({ label }) => label) : []
}

for (const [columns, rows] of [
  [80, 24],
  [160, 50],
] as const) {
  test(`goes to a customer and back, then to the orders of one, at ${columns}x${rows}`, async (t) => {
    const ui = await open("orders", { columns, rows })
    ui.press("5", "j", "l")
    const before = ui.screen()
    // The hint line of a small screen has no room for it.
    assert.equal(before.includes("gd follow"), columns === 160)
    const [, customer] = current(ui)
    await press(ui, "g", "d")
    assert.equal(textOf(ui), `SELECT * FROM public.customers\nWHERE id = ${customer};`)
    assert.deepEqual(ids(ui), [customer])
    assert.equal(ui.app.state.focus, "results")
    t.assert.snapshot(ui.screen(), asText)
    await press(ui, "ctrl+o")
    assert.deepEqual(cell(ui), [5, 1])
    assert.equal(textOf(ui), "SELECT * FROM public.orders;")
    await press(ui, "ctrl+i")
    assert.deepEqual(ids(ui), [customer])

    await press(ui, "g", "r")
    const count = ui.services.shop
      .records("orders")
      .filter(({ customer_id }) => customer_id === customer).length
    assert.deepEqual(choices(ui), [`orders · customer_id · ${count} rows`])
    t.assert.snapshot(ui.screen(), asText)
    await press(ui, "enter")
    assert.equal(textOf(ui), `SELECT * FROM public.orders\nWHERE customer_id = ${customer};`)
    assert.equal(ids(ui).length, count)
    assert.deepEqual(titles(ui), ["orders [+]", "customers [+]"])
  })
}

describe("gd", () => {
  test("compares every column of a composite key", async () => {
    const ui = await open("boxes")
    await press(ui, "l", "g", "d")
    assert.equal(textOf(ui), "SELECT * FROM public.places\nWHERE shelf = 1\n  AND slot = 2;")
    assert.deepEqual(current(ui), ["1", "2"])
    assert.equal(ui.app.state.grid?.rowCount, 1)
  })

  test("says that a NULL leads nowhere, also in another column of the key", async () => {
    const ui = await open("boxes")
    ui.press("j", "l", "g", "d")
    assert.equal(lastMessage(ui), "slot is NULL here, so there is nothing to follow.")
    assert.deepEqual(titles(ui), ["boxes"])
    await show(ui, { schema: "public", name: "categories" })
    ui.press("l", "g", "d")
    assert.equal(lastMessage(ui), "parent_id is NULL here, so there is nothing to follow.")
    assert.equal(textOf(ui), "SELECT * FROM public.categories;")
  })

  test("says why there is nothing to follow", async () => {
    const ui = await open("orders")
    ui.press("g", "d")
    assert.equal(lastMessage(ui), "id has no foreign key to follow.")
    await runQuery(ui, "select shelf from boxes")
    ui.press("g", "d")
    assert.match(lastMessage(ui), /^boxes\.slot is not in these rows\./)
    await runQuery(ui, "select * from boxes where id = 99")
    ui.press("l", "g", "d")
    assert.equal(lastMessage(ui), "There is no row to start from.")
  })

  test("asks which one when the column has several foreign keys", async () => {
    const services = withMoreTables()
    services.shop.foreignKeys.push(reference("boxes", ["shelf"], "products", ["id"]))
    const ui = await open("boxes", { services })
    await press(ui, "l", "g", "d")
    assert.deepEqual(choices(ui), ["products · shelf", "places · shelf, slot"])
    await press(ui, "escape")
    assert.deepEqual(titles(ui), ["boxes"])
    await press(ui, "g", "d", "j", "enter")
    assert.deepEqual(titles(ui), ["boxes", "places [+]"])
    // The row 2 has only one that leads somewhere.
    await press(ui, "ctrl+o", "j", "g", "d")
    assert.deepEqual(titles(ui), ["boxes", "places [+]", "products [+]"])
  })

  test("follows the value that the cell shows, queued or in a new row", async () => {
    const ui = await open("orders")
    await press(ui, "l", "i", "ctrl+u")
    ui.terminal.type("7")
    await press(ui, "enter", "g", "d")
    assert.deepEqual(ids(ui), ["7"])
    await press(ui, "ctrl+o", "o", "g", "d")
    assert.match(lastMessage(ui), /^customer_id takes its default here/)
    await press(ui, "g", "r")
    assert.match(lastMessage(ui), /does not have this new row yet/)
  })

  test("shows the only customer of each order in the same buffer", async () => {
    const ui = await open("orders")
    await press(ui, "l", "g", "d")
    await press(ui, "ctrl+o", "j", "g", "d")
    assert.deepEqual(titles(ui), ["orders", "customers [+]"])
    const [, second] =
      ui.services.shop.tables.find(({ relation }) => relation.name === "orders")?.rows[1] ?? []
    assert.deepEqual(ids(ui), [second])
    // The whole table again.
    await press(ui, "X")
    assert.equal(textOf(ui), "SELECT * FROM public.customers;")
    assert.equal(ui.app.state.grid?.rowCount, ui.services.shop.records("customers").length)
  })

  test("keeps what was typed for the other table", async () => {
    const ui = await open("customers")
    ui.update((state) => {
      state.editor.vim.replaceText("delete from customers;")
    })
    await show(ui, orders)
    await press(ui, "l", "g", "d")
    assert.deepEqual(titles(ui), ["public.customers [+]", "orders", "customers"])
    assert.match(lastMessage(ui), /^The SQL that you typed for customers stays/)
    assert.equal(ids(ui).length, 1)
    assert.ok(!statements(ui).some((sql) => sql.includes("delete")))
    ui.press("g", "t")
    assert.equal(textOf(ui), "delete from customers;")
  })

  test("is refused while a statement runs", async () => {
    const ui = await open("orders")
    ui.services.connections.current?.pause()
    ui.press("R", "l", "g", "d")
    assert.match(lastMessage(ui), /^A statement is still running/)
    ui.services.connections.current?.resume()
    await ui.settle()
    assert.deepEqual(titles(ui), ["orders"])
  })
})

describe("gr", () => {
  test("lists each table with its rows, and starts on one that has some", async () => {
    const services = withMoreTables()
    services.shop.foreignKeys.push(reference("boxes", ["slot"], "orders", ["id"]))
    services.shop.foreignKeys.reverse()
    const ui = await open("orders", { services })
    const items = services.shop.records("order_items")
    const at = services.shop
      .records("orders")
      .findIndex(({ id }) => items.filter((item) => item.order_id === id).length === 1)
    await press(ui, ...Array<string>(at).fill("j"), "g", "r")
    assert.deepEqual(choices(ui), ["boxes · slot · 0 rows", "order_items · order_id · 1 row"])
    const [id] = current(ui)
    await press(ui, "enter")
    assert.equal(textOf(ui), `SELECT * FROM public.order_items\nWHERE order_id = ${id};`)
    assert.equal(ids(ui).length, 1)
  })

  test("compares every column of a composite key", async () => {
    const ui = await open("places")
    await press(ui, "j", "g", "r")
    assert.deepEqual(choices(ui), ["boxes · shelf, slot · 2 rows"])
    await press(ui, "enter")
    assert.deepEqual(ids(ui), ["1", "4"])
  })

  test("says when nothing references the table", async () => {
    const ui = await open("order_items")
    ui.press("g", "r")
    assert.equal(lastMessage(ui), "No table has a foreign key to order_items.")
  })

  test("lists a table whose rows cannot be counted", async () => {
    const services = withMoreTables()
    const denied = { severity: "ERROR", code: "42501", message: "permission denied" }
    services.shop.failOn("count(*)", new PgError(denied))
    const ui = await open("customers", { services })
    await press(ui, "g", "r")
    assert.deepEqual(choices(ui), ["orders · customer_id · not counted"])
  })

  test("sends nothing in a transaction of the user before a table is chosen", async () => {
    const ui = await open("customers")
    await runQuery(ui, "begin")
    await show(ui, { schema: "public", name: "customers" })
    const sent = statements(ui).length
    await press(ui, "g", "r")
    assert.deepEqual(choices(ui), ["orders · customer_id · not counted"])
    assert.equal(statements(ui).length, sent)
  })

  test("can be cancelled while it counts", async () => {
    const ui = await open("customers")
    ui.services.connections.current?.pause()
    ui.press("g", "r")
    assert.match(ui.screen(), /Counting the referencing rows/)
    ui.press("ctrl+c")
    ui.services.connections.current?.resume()
    await ui.settle()
    assert.deepEqual(choices(ui), [])
    assert.deepEqual(ui.app.state.notifications, [])
  })
})

describe("going back", () => {
  test("reads the earlier rows of a table again, on the same cell", async () => {
    const ui = await open("orders")
    ui.press("9", "j", "l")
    const [order, customer] = current(ui)
    await press(ui, "g", "d")
    await press(ui, "g", "r")
    await press(ui, "enter")
    assert.notEqual(textOf(ui), "SELECT * FROM public.orders;")
    ui.press("j")
    await press(ui, "ctrl+o")
    assert.deepEqual(ids(ui), [customer])
    await press(ui, "ctrl+o")
    assert.equal(textOf(ui), "SELECT * FROM public.orders;")
    assert.deepEqual(cell(ui), [9, 1])
    assert.equal(current(ui)[0], order)
    assert.deepEqual(titles(ui), ["orders", "customers [+]"])
    await press(ui, "ctrl+o")
    assert.equal(lastMessage(ui), "There is no earlier buffer to go back to.")

    await press(ui, "2", "g", "i")
    assert.equal(textOf(ui), `SELECT * FROM public.orders\nWHERE customer_id = ${customer};`)
    assert.deepEqual(cell(ui), [1, 0])
    await press(ui, "2", "ctrl+o")
    assert.deepEqual(cell(ui), [9, 1])
  })

  test("goes through the rows of a table that references itself", async () => {
    const ui = await open("categories")
    await press(ui, "2", "j", "l", "g", "d")
    assert.deepEqual(ids(ui), ["2"])
    await press(ui, "l", "g", "d")
    assert.deepEqual(ids(ui), ["1"])
    assert.deepEqual(titles(ui), ["categories [+]"])
    await press(ui, "ctrl+o")
    assert.deepEqual([ids(ui), cell(ui)], [["2"], [0, 1]])
    await press(ui, "ctrl+o")
    assert.deepEqual([ids(ui).length, cell(ui)], [5, [2, 1]])
    await press(ui, "g", "i")
    assert.deepEqual(ids(ui), ["2"])
    await press(ui, "g", "i")
    assert.deepEqual(ids(ui), ["1"])
    await press(ui, "g", "i")
    assert.equal(lastMessage(ui), "There is no later buffer to go forward to.")
  })

  test("does nothing for a row that references itself, once it is alone", async () => {
    const ui = await open("categories")
    await press(ui, "4", "j", "l", "g", "d")
    assert.deepEqual(ids(ui), ["5"])
    const { back } = ui.app.state.buffers
    await press(ui, "l", "g", "d")
    assert.equal(lastMessage(ui), "These rows are already shown.")
    assert.deepEqual(ui.app.state.buffers.back, back)
  })

  test("closes a report that hides the rows", async () => {
    const ui = await open("categories")
    await press(ui, "2", "j", "l", "g", "d")
    ui.press(":")
    ui.terminal.type("report sales-dashboard")
    await press(ui, "enter")
    assert.notEqual(ui.app.state.report.opened, null)
    await press(ui, "ctrl+o")
    assert.equal(ui.app.state.report.opened, null)
    assert.deepEqual([ids(ui).length, cell(ui)], [5, [2, 1]])
  })

  test("never replaces what was typed since", async () => {
    const ui = await open("categories")
    await press(ui, "2", "j", "l", "g", "d")
    const typed = "delete from categories;"
    ui.update((state) => {
      state.editor.vim.replaceText(typed)
    })
    await press(ui, "ctrl+o")
    assert.equal(textOf(ui), typed)
    assert.match(lastMessage(ui), /^The earlier rows of public\.categories are not shown again/)
    await press(ui, "g", "i")
    assert.equal(textOf(ui), typed)
    assert.ok(!statements(ui).some((sql) => sql.includes("delete")))
  })

  test("waits for the statement that runs before it reads rows again", async () => {
    const ui = await open("categories")
    await press(ui, "2", "j", "l", "g", "d")
    ui.services.connections.current?.pause()
    ui.press("R", "ctrl+o")
    assert.match(lastMessage(ui), /^A statement is still running/)
    ui.services.connections.current?.resume()
    await ui.settle()
    assert.deepEqual(ids(ui), ["2"])
    await press(ui, "ctrl+o")
    assert.equal(ids(ui).length, 5)
  })

  test("closing the buffer of a table forgets its earlier rows", async () => {
    const ui = await open("orders")
    await press(ui, "l", "g", "d")
    await press(ui, "g", "r")
    await press(ui, "enter")
    ui.press(":")
    ui.terminal.type("bd")
    await press(ui, "enter")
    assert.deepEqual(titles(ui), ["customers [+]"])
    assert.deepEqual(ui.app.state.buffers.back, [])
    assert.deepEqual(ui.app.state.buffers.forward, [])
  })

  test("leaving the connection forgets the earlier rows", async () => {
    const ui = await open("categories")
    await press(ui, "2", "j", "l", "g", "d")
    assert.equal(ui.app.state.buffers.back.length, 1)
    await press(ui, "g", "1", "x")
    assert.equal(ui.app.state.session.connection, null)
    assert.deepEqual(ui.app.state.buffers.back, [])
  })
})
