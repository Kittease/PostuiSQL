import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { openUiTest, shownTheme, type UiTest } from "../../../test/helpers/ui.ts"
import {
  computedField,
  createFakeServices,
  type FakeServices,
  fakeColumn,
  fakeTable,
} from "../../core/fakes/index.ts"
import type { RelationRef, Snippet } from "../../core/index.ts"
import { focusPanel, openObject, showTab } from "../actions.ts"
import { currentItem } from "../components/list.ts"
import { countDelayMs } from "../grid/rows.ts"
import { openSnippet } from "../open-snippet.ts"
import { openTable } from "../open-table.ts"
import { openReport } from "../report/report.ts"

// Update the snapshots with: node --test --test-update-snapshots src/ui/structure/structure.test.ts
const asText = { serializers: [(value: string) => value] }

const orders: RelationRef = { schema: "public", name: "orders" }

interface Options {
  readonly columns?: number
  readonly rows?: number
  readonly services?: FakeServices
}

/** Presses keys, then waits for what they started. */
async function press(ui: UiTest, ...keys: string[]): Promise<void> {
  ui.press(...keys)
  await ui.settle()
}

/** Shows the structure of a table, as if it had been opened, with the focus on it. */
function showStructure(ui: UiTest, relation: RelationRef): void {
  ui.update((state) => {
    openObject(state, { kind: "table", relation })
    showTab(state, "structure")
    focusPanel(state, "results")
  })
}

/** Connects to the first profile, and shows the structure of a table. */
async function openStructure(relation = orders, options: Options = {}): Promise<UiTest> {
  const ui = openUiTest(options)
  await ui.settle()
  await press(ui, "enter")
  showStructure(ui, relation)
  await ui.settle()
  return ui
}

/** Runs a statement from the SQL panel, and shows the tab. */
async function runQuery(ui: UiTest, sql: string): Promise<void> {
  ui.update((state) => {
    openObject(state, { kind: "query", title: "scratch" }, sql)
    focusPanel(state, "sql")
  })
  await press(ui, "enter")
  ui.update((state) => {
    showTab(state, "structure")
    focusPanel(state, "results")
  })
  await ui.settle()
}

/** The lines of the panel, without its border and the spaces at their end. */
function lines(ui: UiTest): string[] {
  const at = ui.terminal.find("6  Results")
  assert.ok(at)
  const left = at.x - 3
  const shown: string[] = []
  for (const line of ui.terminal.screen().slice(at.y + 1)) {
    if (line.charAt(left) !== "│") {
      break
    }
    shown.push(line.slice(left + 2, -1).trimEnd())
  }
  return shown.slice(0, shown.findLastIndex((line) => line !== "") + 1)
}

const current = (ui: UiTest) => currentItem(ui.app.state.structure.list)?.label
const messages = (ui: UiTest) => ui.app.state.notifications.map(({ message }) => message)
const hints = (ui: UiTest) => ui.terminal.screen().at(-1)?.trim() ?? ""

for (const [columns, rows] of [
  [80, 24],
  [160, 50],
] as const) {
  describe(`at ${columns}x${rows}`, () => {
    test("the tab shows how the open table is made", async (t) => {
      const ui = await openStructure(orders, { columns, rows })
      t.assert.snapshot(ui.screen(), asText)
      assert.match(ui.screen(), /─ table · 8 columns ─╯/)
      await press(ui, "D")
      t.assert.snapshot(ui.screen(), asText)
    })

    test("the vim keys go through all of it, titles included", async () => {
      const ui = await openStructure(orders, { columns, rows })
      const top = lines(ui)
      assert.match(top[0] ?? "", /^Column +Key +Type +Null +Default/)
      assert.match(current(ui) ?? "", /^id /)
      ui.press("j")
      assert.match(current(ui) ?? "", /^customer_id /)
      ui.press("7", "j")
      assert.match(current(ui) ?? "", /^orders_pkey {2}primary/)
      ui.press("G")
      assert.deepEqual(lines(ui).slice(-2), ["Trigger", "  none"])
      ui.press("ctrl+u", "k")
      assert.notEqual(current(ui), "none")
      ui.press("g", "g")
      assert.deepEqual(lines(ui), top)
      ui.press("ctrl+d")
      assert.doesNotMatch(current(ui) ?? "", /^id /)
    })

    test("Enter on a foreign key opens the other table, in both directions", async () => {
      const ui = await openStructure(orders, { columns, rows })
      ui.press("/")
      ui.terminal.type("→ customers")
      await press(ui, "enter", "enter")
      const { state } = ui.app
      assert.deepEqual(state.open, {
        kind: "table",
        relation: { schema: "public", name: "customers" },
      })
      assert.equal(state.editor.vim.buffer.text, "SELECT * FROM public.customers;")

      ui.update(() => {
        showTab(state, "structure")
        focusPanel(state, "results")
      })
      await ui.settle()
      assert.match(lines(ui).join("\n"), /email +unique +citext/)
      ui.press("/")
      ui.terminal.type("← orders")
      await press(ui, "enter", "l")
      assert.deepEqual(state.open, { kind: "table", relation: orders })
    })

    test("D shows the DDL of the catalog, which scrolls, and D again the parts", async () => {
      const ui = await openStructure(orders, { columns, rows })
      const parts = lines(ui)
      await press(ui, "D")
      const { connection } = ui.app.state.session
      assert.ok(connection)
      const ddl = await ui.services.catalog.ddl(connection, orders)
      const seen = [...lines(ui)]
      for (let last = ""; last !== ui.screen(); ) {
        last = ui.screen()
        ui.press("j")
        if (last !== ui.screen()) {
          seen.push(lines(ui).at(-1) ?? "")
        }
      }
      const words = (text: string) => text.split(/\s+/).join("")
      assert.equal(words(seen.join(" ")), words(ddl))

      const end = lines(ui)
      ui.press("g", "g")
      assert.equal(lines(ui)[0], "CREATE TABLE public.orders (")
      ui.press("G")
      assert.deepEqual(lines(ui), end)
      ui.press("ctrl+b", "ctrl+b", "ctrl+d", "ctrl+u")
      assert.match(ui.screen(), /─ DDL · 1-\d+ of \d+ ─╯/)
      ui.press("ctrl+f", "k", "2", "G", "1", "G")
      assert.equal(lines(ui)[0], "CREATE TABLE public.orders (")
      await press(ui, "D")
      assert.deepEqual(lines(ui), parts)
    })
  })
}

/** A condition that no screen shows on one row, which ends with `last_word`. */
const longCondition = `((customer_id = current_customer()) AND ${"(status <> 'cancelled'::order_status) AND ".repeat(8)}(EXISTS ( SELECT 1\n   FROM memberships\n  WHERE (memberships.team = last_word))))`

const securedOrders = fakeTable({
  oid: 16520,
  name: "orders",
  columns: [fakeColumn("id", "bigint"), fakeColumn("customer_id", "bigint")],
  rows: [],
  rowSecurity: {
    enabled: true,
    forced: true,
    policies: [
      {
        name: "own_orders",
        permissive: true,
        roles: ["public"],
        command: "ALL",
        using: longCondition,
        check: null,
      },
      {
        name: "recent",
        permissive: false,
        roles: ["readonly"],
        command: "SELECT",
        using: "(id > 10)",
        check: null,
      },
    ],
  },
})

for (const [columns, rows] of [
  [80, 24],
  [160, 50],
] as const) {
  test(`policies are cut, and Enter shows all of one, at ${columns}x${rows}`, async (t) => {
    const services = createFakeServices()
    const at = services.shop.tables.findIndex(({ relation }) => relation.name === "orders")
    services.shop.tables[at] = securedOrders
    const ui = await openStructure(orders, { columns, rows, services })
    ui.press("G")
    assert.match(current(ui) ?? "", /^recent {2}restrictive {2}SELECT {2}readonly {2}USING/)
    assert.match(ui.screen(), /enabled, forced on the owner too/)
    assert.match(ui.screen(), /own_orders {2}permissive .*…/)
    assert.doesNotMatch(ui.screen(), /last_word/)
    t.assert.snapshot(ui.screen(), asText)

    await press(ui, "k", "enter")
    assert.match(ui.screen(), /policy own_orders/)
    assert.match(ui.screen(), /last_word/)
    t.assert.snapshot(ui.screen(), asText)
    await press(ui, "y")
    assert.equal(
      ui.services.clipboard.text,
      `CREATE POLICY own_orders ON public.orders\n  AS PERMISSIVE\n  FOR ALL\n  TO public\n  USING (${longCondition});`,
    )
    await press(ui, "escape")
    assert.match(current(ui) ?? "", /^own_orders /)
  })
}

test("the DDL has the colours of the editor", async () => {
  const ui = await openStructure()
  await press(ui, "D")
  const colorOf = (text: string) => {
    const at = ui.terminal.find(text)
    assert.ok(at, text)
    return ui.terminal.cell(at.x, at.y).fg
  }
  assert.equal(colorOf("CREATE TABLE"), shownTheme.syntax.keyword)
  assert.equal(colorOf("public.orders ("), shownTheme.text)
  assert.equal(colorOf("'pending'"), shownTheme.syntax.string)
})

describe("y", () => {
  test("copies the DDL as the catalog gives it, from both views", async () => {
    const ui = await openStructure()
    const { connection } = ui.app.state.session
    assert.ok(connection)
    const ddl = await ui.services.catalog.ddl(connection, orders)
    await press(ui, "y")
    assert.equal(ui.services.clipboard.text, ddl)
    assert.deepEqual(messages(ui), ["Copied the DDL of orders."])
    ui.services.clipboard.text = ""
    await press(ui, "D", "y")
    assert.equal(ui.services.clipboard.text, ddl)
  })

  test("says when the clipboard fails", async () => {
    const ui = await openStructure()
    ui.services.clipboard.failNext(new Error("xclip is missing."))
    await press(ui, "y")
    assert.deepEqual(messages(ui), [
      "The DDL was not copied. The system clipboard failed: xclip is missing.",
    ])
  })
})

test("Enter on another row says what it is for", async () => {
  const ui = await openStructure()
  await press(ui, "enter")
  assert.deepEqual(messages(ui), ["Only a foreign key leads to another table."])
  assert.deepEqual(ui.app.state.open, { kind: "table", relation: orders })
})

test("a match is found and highlighted in any cell", async () => {
  const ui = await openStructure()
  ui.press("/")
  ui.terminal.type("'EUR'")
  ui.press("enter")
  assert.match(current(ui) ?? "", /^currency /)
  const at = ui.terminal.find("'EUR'")
  assert.ok(at)
  assert.equal(ui.terminal.cell(at.x, at.y).bg, shownTheme.match)
})

test("a view has its columns, and its DDL", async () => {
  const ui = await openStructure({ schema: "public", name: "v_monthly_revenue" })
  assert.deepEqual(
    lines(ui).map((line) => line.trim().replace(/ {2,}/g, "  ")),
    ["Column  Type  Null", "month  text  yes", "orders  bigint  yes", "revenue  numeric  yes"],
  )
  assert.match(ui.screen(), /─ view · 3 columns ─/)
  await press(ui, "D")
  assert.equal(lines(ui)[0], "CREATE VIEW public.v_monthly_revenue AS")
})

describe("a query that is not a table", () => {
  const answer = {
    fields: [
      computedField("month"),
      { ...computedField("revenue", 1700), typeModifier: 655366 },
      computedField("revenue", 1184),
    ],
    rows: [["Jan", "1.00", null]],
  }

  test("has the columns of its result and their types", async () => {
    const services = createFakeServices()
    services.shop.respond("select 1", answer)
    const ui = openUiTest({ services })
    await ui.settle()
    assert.doesNotMatch(ui.screen(), /Structure/)
    await press(ui, "enter")
    await runQuery(ui, "select 1")
    assert.deepEqual(
      lines(ui).map((line) => line.trim().replace(/ {2,}/g, "  ")),
      ["Column  Type", "month  text", "revenue  numeric(10,2)", "revenue  timestamptz"],
    )
    assert.match(ui.screen(), /─ result · 3 columns ─/)
    assert.doesNotMatch(hints(ui), /DDL/)
    await press(ui, "D")
    await press(ui, "y")
    assert.deepEqual(messages(ui).slice(-1), [
      "Only a table or a view has DDL. Open one to see how it is made.",
    ])
    assert.equal(services.clipboard.text, "")
    ui.press("j")
    assert.equal(current(ui), "revenue  numeric(10,2)")
  })

  test("has them for a snippet too, once it ran", async () => {
    const services = createFakeServices()
    services.shop.respond("select 1", answer)
    const ui = openUiTest({ services })
    await ui.settle()
    await press(ui, "enter")
    const snippet: Snippet = {
      scope: "repo",
      name: "sales/monthly",
      text: "select 1;\n",
      title: null,
      description: null,
      params: [],
      chart: null,
    }
    ui.update(() => openSnippet(ui.app, snippet))
    await ui.settle()
    assert.doesNotMatch(ui.screen(), /Structure/)
    await press(ui, "enter")
    ui.update((state) => {
      showTab(state, "structure")
      focusPanel(state, "results")
    })
    await ui.settle()
    assert.equal(lines(ui).length, 4)
    assert.match(ui.screen(), /─ result · 3 columns ─/)
  })

  test("takes the place of the open table, until its rows are read again", async () => {
    const services = createFakeServices()
    services.shop.respond("select 1", answer)
    const ui = await openStructure(orders, { services })
    const table = lines(ui)
    const run = async (sql: string) => {
      ui.update((state) => {
        state.editor.vim.replaceText(sql)
        focusPanel(state, "sql")
      })
      await press(ui, "enter")
      ui.update((state) => showTab(state, "structure"))
      await ui.settle()
    }
    await run("select 1")
    assert.match(ui.screen(), /─ result · 3 columns ─/)
    await run("SELECT * FROM public.orders;")
    assert.deepEqual(lines(ui), table)
    // A statement without rows says nothing about columns.
    services.shop.respond("update orders set total = 1 where id = 1", { command: "UPDATE 1" })
    await run("update orders set total = 1 where id = 1")
    assert.deepEqual(lines(ui), table)
  })
})

describe("reading", () => {
  test("starts when the tab is shown, once for each table", async () => {
    const services = createFakeServices()
    let reads = 0
    const { detail } = services.catalog
    services.catalog.detail = (...given) => {
      reads++
      return detail.apply(services.catalog, given)
    }
    const ui = openUiTest({ services })
    await ui.settle()
    await press(ui, "enter")
    ui.update((state) => openObject(state, { kind: "table", relation: orders }))
    await ui.settle()
    assert.equal(reads, 0)
    ui.update((state) => showTab(state, "structure"))
    await ui.settle()
    assert.equal(reads, 1)
    ui.press("g", "6")
    await press(ui, "j", "]", "[")
    assert.equal(reads, 1)
    assert.match(current(ui) ?? "", /^customer_id /)
  })

  test("does not wait for the count of the rows it hides", async () => {
    const services = createFakeServices()
    const ui = openUiTest({ services })
    await ui.settle()
    await press(ui, "enter")
    ui.update(() => openTable(ui.app, { schema: "audit", name: "events" }))
    await ui.settle()
    const { grid } = ui.app.state
    const { current: connection } = services.connections
    assert.ok(grid !== null && connection !== null)
    connection.pause()
    ui.advance(countDelayMs)
    await press(ui, "]")
    assert.match(lines(ui)[4] ?? "", /^ {2}action /)
    connection.resume()
    await ui.settle()
    assert.equal(grid.rowCount, null)
  })

  test("waits while a report is in the place of the tabs", async () => {
    const services = createFakeServices()
    services.config.reports.items = [
      {
        scope: "repo",
        name: "empty",
        title: "Empty",
        refreshSeconds: null,
        params: [],
        blocks: [],
      },
    ]
    const ui = await openStructure(orders, { services })
    ui.app.run(() => openReport(ui.app, { scope: "repo", name: "empty" }))
    await ui.settle()
    const { state } = ui.app
    assert.notEqual(state.report.opened, null)
    state.structure.version = -1
    await press(ui, "j", "D")
    assert.equal(state.structure.version, -1)
    assert.equal(state.structure.showsDdl, false)
    await press(ui, "escape")
    assert.notEqual(state.structure.version, -1)
    assert.match(lines(ui)[1] ?? "", /^ {2}id +pk/)
  })

  test("a failure is explained, and R tries again", async () => {
    const services = createFakeServices()
    const ui = openUiTest({ services })
    await ui.settle()
    await press(ui, "enter")
    services.catalog.failNext(new Error("The server is shutting down"))
    showStructure(ui, orders)
    await ui.settle()
    const failure =
      /The structure could not be read\. The server is shutting down\. Refresh to try again\./
    assert.match(lines(ui).join(" "), failure)
    await press(ui, "R")
    assert.match(lines(ui)[1] ?? "", /^ {2}id +pk/)

    services.catalog.failNext(new Error("The server is shutting down"))
    await press(ui, "D")
    assert.match(lines(ui).join(" "), /The DDL could not be read\. The server is shutting down\./)
    await press(ui, "R")
    assert.equal(lines(ui)[0], "CREATE TABLE public.orders (")
  })

  test("R shows what changed, and keeps the cursor", async () => {
    const services = createFakeServices()
    const ui = await openStructure(orders, { services })
    ui.press("3", "j")
    assert.match(current(ui) ?? "", /^total /)
    const at = services.shop.tables.findIndex(({ relation }) => relation.name === "orders")
    services.shop.tables[at] = fakeTable({
      oid: 16520,
      name: "orders",
      columns: [fakeColumn("total", "text"), fakeColumn("note", "text")],
      rows: [],
    })
    await press(ui, "R")
    assert.equal(current(ui), "total  text  no")
    assert.match(lines(ui)[2] ?? "", /^ {2}note /)
    assert.match(ui.screen(), /─ table · 2 columns ─/)
  })

  test("what comes for another table is dropped", async () => {
    const services = createFakeServices()
    const ui = openUiTest({ services })
    await ui.settle()
    await press(ui, "enter")
    services.catalog.pause()
    showStructure(ui, orders)
    assert.deepEqual(lines(ui), ["Loading…"])
    showStructure(ui, { schema: "audit", name: "events" })
    services.catalog.resume()
    await ui.settle()
    assert.match(lines(ui)[4] ?? "", /^ {2}action /)
    assert.match(ui.screen(), /─ table · 5 columns ─/)
  })

  test("a table that is gone, or newer than the catalog, is explained", async () => {
    const services = createFakeServices()
    const ui = await openStructure({ schema: "public", name: "gone" }, { services })
    assert.match(lines(ui).join(" "), /relation "public\.gone" does not exist\./)
    services.shop.tables.push(
      fakeTable({ oid: 1, name: "fresh", columns: [fakeColumn("id", "bigint")], rows: [] }),
    )
    showStructure(ui, { schema: "public", name: "fresh" })
    await ui.settle()
    assert.match(lines(ui).join(" "), /It is newer than the tables that were read\./)
    await press(ui, "R")
    assert.match(lines(ui)[1] ?? "", /^ {2}id +bigint/)
  })
})

test("leaving the connection empties the tab", async () => {
  const ui = await openStructure()
  await press(ui, "g", "1", "x")
  assert.doesNotMatch(ui.screen(), /Structure/)
  assert.equal(ui.app.state.tab, "structure")
  assert.match(ui.screen(), /▄██▄████▄██▄/)
})

for (const [columns, rows] of [
  [80, 24],
  [160, 50],
] as const) {
  test(`the mouse in the list and on the DDL at ${columns}x${rows}`, async () => {
    const ui = await openStructure(orders, { columns, rows })
    const { structure } = ui.app.state
    const place = ui.terminal.find("customer_id ")
    assert.ok(place, ui.screen())
    ui.press("g", "1")
    ui.terminal.click(place.x, place.y)
    assert.match(current(ui) ?? "", /^customer_id /)
    assert.equal(ui.app.state.focus, "results")

    await press(ui, "D", "g", "1")
    const top = lines(ui)
    ui.terminal.wheel(place.x, place.y, "down")
    const { ddl } = structure
    assert.ok(ddl)
    // A tall panel shows all of it.
    const isLong = /^1-(\d+) of (?!\1$)/.test(ddl.position) || !ddl.position.startsWith("1-")
    assert.equal(isLong, rows === 24, ddl.position)
    assert.equal(lines(ui)[0] === top[0], !isLong)
    assert.equal(ui.app.state.focus, "profiles")
    ui.terminal.wheel(place.x, place.y, "up")
    assert.deepEqual(lines(ui), top)
    ui.terminal.click(place.x, place.y)
    assert.equal(ui.app.state.focus, "results")
    assert.deepEqual(lines(ui), top)
  })
}

test("each buffer keeps its place in its structure, and what is read late goes to the right one", async () => {
  const ui = await openStructure(orders)
  ui.press("j", "j")
  const place = current(ui)
  const { state } = ui.app
  const connection = ui.services.connections.current
  connection?.pause()
  ui.update(() => {
    openTable(ui.app, { schema: "public", name: "customers" })
    showTab(state, "structure")
  })
  // Its structure is asked for, then its buffer is left.
  await new Promise<void>((resolve) => setImmediate(resolve))
  ui.terminal.settle()
  ui.press("ctrl+o")
  connection?.resume()
  await ui.settle()
  assert.equal(current(ui), place)
  assert.equal(state.structure.relation?.name, "orders")
  // The choice of the DDL is that of the buffers opened from this one.
  await press(ui, "D")
  ui.update(() => {
    openTable(ui.app, { schema: "public", name: "products" })
    showTab(state, "structure")
  })
  await ui.settle()
  assert.match(lines(ui)[0] ?? "", /^CREATE TABLE public\.products/)
  // The structure of this one came while it was behind.
  ui.press("g", "5", "g", "T")
  await ui.settle()
  assert.equal(state.structure.relation?.name, "customers")
  assert.equal(state.structure.status, "ready")
  assert.equal(state.structure.showsDdl, false)
})
