import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { openUiTest, type UiTest } from "../../../test/helpers/ui.ts"
import {
  createFakeServices,
  type FakeServices,
  fakeColumn,
  fakeTable,
} from "../../core/fakes/index.ts"
import { PgError, type RelationKind } from "../../core/index.ts"
import { currentItem } from "../components/list.ts"
import { openSample } from "../demo.ts"
import { darkTheme } from "../theme.ts"

/** A relation with one column. */
function relation(oid: number, schema: string, name: string, kind: RelationKind = "table") {
  return fakeTable({ oid, schema, name, kind, columns: [fakeColumn("id", "bigint")], rows: [] })
}

/** Presses keys, then waits for what they started. */
async function press(ui: UiTest, ...keys: string[]): Promise<void> {
  ui.press(...keys)
  await ui.settle()
}

/** Connects to the first profile and gives the focus to the panel. */
async function openSchema(
  options: { columns?: number; rows?: number; services?: FakeServices } = {},
): Promise<UiTest> {
  const ui = openUiTest(options)
  await ui.settle()
  await press(ui, "enter", "g", "2")
  return ui
}

/** The lines of the panel, without its border. */
function lines(ui: UiTest): string[] {
  const at = ui.terminal.find("2 Schema")
  assert.ok(at)
  const shown: string[] = []
  for (const line of ui.terminal.screen().slice(at.y + 1)) {
    if (line.startsWith("╰")) {
      break
    }
    const text = line.slice(2, line.indexOf("│", 1)).trimEnd()
    if (text !== "") {
      shown.push(text.replace(/ {2,}(?=\S+$)/, "  "))
    }
  }
  return shown
}

const current = (ui: UiTest) => currentItem(ui.app.state.schema.list)?.label
const textOf = (ui: UiTest) => ui.app.state.editor.vim.buffer.text
const messages = (ui: UiTest) => ui.app.state.notifications.map(({ message }) => message)
const hints = (ui: UiTest) => ui.terminal.screen().at(-1)?.trim() ?? ""

const shopTree = [
  "▾ public",
  "  t customers  12.4k",
  "  t order_items  3.2M",
  "  t orders  1.0M",
  "  t products  8",
  "  v v_monthly_revenue",
  "▾ audit",
  "  t events  48.0M",
]

for (const [columns, rows] of [
  [80, 24],
  [160, 50],
] as const) {
  describe(`at ${columns}x${rows}`, () => {
    test("connecting lists the relations by schema, with their kind and their rows", async () => {
      const ui = openUiTest({ columns, rows })
      await ui.settle()
      ui.press("g", "2")
      assert.deepEqual(lines(ui), ["No tables yet"])
      await press(ui, "g", "1", "enter", "g", "2")
      assert.deepEqual(lines(ui), shopTree)
    })

    test("the border names the kind of the relation under the cursor", async () => {
      const services = createFakeServices()
      services.shop.tables.push(
        relation(1, "kinds", "a", "partitioned-table"),
        relation(2, "kinds", "b", "foreign-table"),
        relation(3, "kinds", "c", "materialized-view"),
      )
      const ui = await openSchema({ columns, rows, services })
      assert.doesNotMatch(ui.screen(), /─ table ─/)
      ui.press("j")
      assert.match(ui.screen(), /─ table ─+╯/)
      ui.press("4", "j")
      assert.match(ui.screen(), /─ view ─+╯/)
      ui.press("G", "2", "k")
      assert.deepEqual(lines(ui).slice(-3), ["  p a", "  f b", "  m c"])
      for (const name of ["partitioned table", "foreign table", "materialized view"]) {
        assert.ok(ui.screen().includes(`─ ${name} ─`), name)
        ui.press("j")
      }
    })

    test("Enter opens the relation: its statement, and its rows", async () => {
      const ui = await openSchema({ columns, rows })
      await press(ui, "G", "enter")
      const { state } = ui.app
      assert.equal(textOf(ui), "SELECT * FROM audit.events;")
      assert.match(ui.screen(), /SELECT \* FROM audit\.events;/)
      assert.deepEqual(state.open, {
        kind: "table",
        relation: { schema: "audit", name: "events" },
      })
      assert.equal(state.focus, "results")
      assert.match(ui.screen(), / row 1 of ~48000000 /)
      const at = ui.terminal.find("t events")
      assert.ok(at)
      const { fg, bold } = ui.terminal.cell(at.x + 2, at.y)
      assert.deepEqual({ fg, bold }, { fg: darkTheme.focus, bold: true })
    })

    test("a search finds a table by a part of its name, in every schema", async () => {
      const ui = await openSchema({ columns, rows })
      // Folded, as a schema with many tables would be.
      ui.press("G", "h", "g", "g", "/")
      ui.terminal.type("vent")
      assert.equal(current(ui), "events")
      assert.deepEqual(lines(ui).slice(0, -1).at(-1), "  t events  48.0M")
      ui.press("enter", "g", "g", "/")
      ui.terminal.type("order")
      assert.equal(current(ui), "order_items")
      ui.press("enter", "n")
      assert.equal(current(ui), "orders")
    })

    test("a failure is explained, and R tries again", async () => {
      const services = createFakeServices()
      services.catalog.failNext(
        new PgError({ severity: "ERROR", code: "42501", message: "permission denied" }),
      )
      const ui = await openSchema({ columns, rows, services })
      assert.match(lines(ui).join(" "), /Could not be read\. +Refresh to try +again\./)
      assert.deepEqual(messages(ui), ["The tables could not be read. permission denied."])
      await press(ui, "R")
      assert.deepEqual(lines(ui), shopTree)
    })
  })
}

test("the panel and the hint line say that the tables are being read", async () => {
  const services = createFakeServices()
  services.catalog.pause()
  const ui = openUiTest({ services })
  while (ui.app.busy()) {
    await ui.app.idle()
  }
  ui.press("enter", "g", "2")
  for (let turns = 0; turns < 50 && ui.app.state.schema.status !== "loading"; turns++) {
    await Promise.resolve()
  }
  ui.update(() => {})
  assert.deepEqual(lines(ui), ["Loading…"])
  assert.match(hints(ui), /Reading the tables$/)
  services.catalog.resume()
  await ui.settle()
  assert.deepEqual(lines(ui), shopTree)
  assert.doesNotMatch(hints(ui), /Reading/)
})

describe("R", () => {
  test("shows what was created and dropped, and keeps the cursor and the folds", async () => {
    const services = createFakeServices()
    const ui = await openSchema({ services })
    ui.press("G", "h", "g", "g", "3", "j")
    assert.equal(current(ui), "orders")
    services.shop.tables.push(relation(1, "public", "invoices"))
    services.shop.tables.splice(0, 1)
    assert.doesNotMatch(ui.screen(), /invoices/)
    await press(ui, "R")
    assert.deepEqual(lines(ui), [
      "▾ public",
      "  t invoices",
      "  t order_items  3.2M",
      "  t orders  1.0M",
      "  t products  8",
      "  v v_monthly_revenue",
      "▸ audit",
    ])
    assert.equal(current(ui), "orders")
  })

  test("keeps the tree when it fails", async () => {
    const services = createFakeServices()
    const ui = await openSchema({ services })
    services.catalog.failNext(new Error("The connection was lost"))
    await press(ui, "R")
    assert.deepEqual(lines(ui), shopTree)
    assert.deepEqual(messages(ui), ["The tables could not be read. The connection was lost."])
  })

  test("is not sent twice, and needs a connection", async () => {
    const services = createFakeServices()
    const ui = await openSchema({ services })
    const { schema } = ui.app.state
    const { reads } = schema
    ui.press("R", "R", "R")
    assert.equal(schema.reads, reads + 1)
    await ui.settle()
    await press(ui, "g", "1", "x", "g", "2")
    ui.advance(60_000)
    ui.press("R")
    assert.equal(messages(ui).at(-1), "Not connected. Connect to a profile to see its tables.")
  })
})

describe("the system schemas", () => {
  test("are shown folded with a key, and hidden with the same one", async () => {
    const services = createFakeServices()
    services.shop.tables.push(relation(1, "pg_catalog", "pg_class"))
    const ui = await openSchema({ columns: 160, rows: 50, services })
    assert.deepEqual(lines(ui), shopTree)
    assert.match(hints(ui), /R refresh · \. system schemas/)
    ui.press(".")
    assert.deepEqual(lines(ui), [...shopTree, "▸ information_schema", "▸ pg_catalog"])
    ui.press("G", "l", "j")
    assert.equal(current(ui), "pg_class")
    await press(ui, "R")
    assert.equal(current(ui), "pg_class")
    ui.press(".")
    assert.deepEqual(lines(ui), shopTree)
    assert.equal(current(ui), "events")
  })

  test("are not searched while they are hidden", async () => {
    const services = createFakeServices()
    services.shop.tables.push(relation(1, "pg_catalog", "pg_class"))
    const ui = await openSchema({ services })
    ui.press("/")
    ui.terminal.type("pg_cl")
    ui.press("enter")
    assert.deepEqual(messages(ui), ['Nothing in this list matches "pg_cl".'])
  })
})

describe("opening", () => {
  test("quotes the names that need it, and shows their control characters", async () => {
    const services = createFakeServices()
    services.shop.tables.push(relation(1, "Odd.Schema", 'two\n"lines"'))
    const ui = await openSchema({ columns: 160, rows: 50, services })
    ui.press("/")
    ui.terminal.type("lines")
    await press(ui, "enter", "enter")
    assert.equal(textOf(ui), 'SELECT * FROM "Odd.Schema"."two\n""lines""";')
    assert.ok(lines(ui).includes('  t two\\n"lines"'), lines(ui).join("\n"))
    assert.equal(ui.app.state.focus, "results")
    assert.equal(ui.app.state.run.results[0]?.sql, 'SELECT * FROM "Odd.Schema"."two\n""lines"""')
  })

  test("keeps a statement that was typed in a buffer of its own", async () => {
    const ui = await openSchema()
    ui.press("g", "5", "i")
    ui.terminal.type("SELECT 1")
    ui.press("escape", "g", "2", "j")
    await press(ui, "enter")
    assert.equal(textOf(ui), "SELECT * FROM public.customers;")
    ui.press("ctrl+o")
    assert.equal(textOf(ui), "SELECT 1")
  })

  test("the table whose rows are on the screen goes to them", async () => {
    const ui = openUiTest()
    ui.app.run(() => openSample(ui.app))
    await ui.settle()
    await press(ui, "g", "2", "3", "j", "enter")
    const { state } = ui.app
    assert.equal(state.focus, "results")
    assert.notEqual(state.grid, null)
    await press(ui, "g", "2", "j", "enter")
    assert.equal(textOf(ui), "SELECT * FROM public.products;")
    assert.equal(state.run.results[0]?.sql, "SELECT * FROM public.products")
    await press(ui, "g", "2", "k", "enter")
    assert.equal(textOf(ui), "SELECT * FROM public.orders;")
    assert.equal(state.focus, "results")
    assert.equal(state.run.results[0]?.sql, "SELECT * FROM public.orders")
  })
})

describe("another connection", () => {
  test("a disconnection empties the panel and ends its search", async () => {
    const ui = await openSchema()
    ui.press("/")
    ui.terminal.type("or")
    assert.notEqual(ui.app.state.searching, null)
    ui.update(({ session }) => {
      session.connection = null
      for (const follower of session.followers) {
        follower()
      }
    })
    assert.deepEqual(lines(ui), ["No tables yet"])
    assert.equal(ui.app.state.searching, null)
  })

  test("what the previous one was still reading is dropped", async () => {
    const services = createFakeServices()
    const ui = await openSchema({ services })
    services.catalog.pause()
    ui.press("R", "g", "1", "x")
    services.catalog.failNext(new Error("The connection is closed."))
    services.catalog.resume()
    await ui.settle()
    ui.press("g", "2")
    assert.deepEqual(lines(ui), ["No tables yet"])
    assert.deepEqual(messages(ui), ["Disconnected from shop-local."])
    await press(ui, "g", "1", "enter", "g", "2")
    assert.deepEqual(lines(ui), shopTree)
  })
})
