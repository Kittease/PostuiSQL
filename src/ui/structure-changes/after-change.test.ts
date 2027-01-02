// What the panels, the buffers, the queue and the history have after a table changed.
import assert from "node:assert/strict"
import { after, describe, test } from "node:test"
import { openUiTest, type UiTest } from "../../../test/helpers/ui.ts"
import { createFakeServices, type FakeServices, fakeColumn } from "../../core/fakes/index.ts"
import {
  ConnectionError,
  type Engine,
  PgError,
  RefusedError,
  type Relation,
  type RelationRef,
  type StructureChange,
  type StructurePlan,
} from "../../core/index.ts"
import { engines } from "../../engines/index.ts"
import { focusPanel, openObject, showTab } from "../actions.ts"
import { contentOf, nameOf } from "../buffers/buffers.ts"
import { currentItem, goToEnd } from "../components/list.ts"
import { openSample } from "../demo.ts"
import { type HistoryEntry, readEntries } from "../history/entries.ts"
import { historyPath } from "../history/record.ts"
import { openTable } from "../open-table.ts"
import { openReport } from "../report/report.ts"
import { runOpened } from "../run/run.ts"
import { startChange } from "./start.ts"
import { openStructureReview } from "./structure-review.ts"
import { engineWith, samplePlan, sampleRules } from "./testing.ts"

const sizes = [
  [80, 24],
  [160, 50],
] as const

const orders: RelationRef = { schema: "public", name: "orders" }
const customers: RelationRef = { schema: "public", name: "customers" }

const sqlOfChange = "ALTER TABLE public.orders\n  ADD COLUMN note text"
let plan: StructurePlan = samplePlan([sqlOfChange])

const withForms = engineWith(sampleRules(() => Promise.resolve(plan)))
// The registry is the only way for the app to find an engine. Each test file has its own process.
const registry = engines as Engine[]
registry.push(withForms)
after(() => {
  registry.length -= 1
})

const addNote: StructureChange = {
  kind: "add-column",
  relation: orders,
  column: {
    name: "note",
    type: "text",
    nullable: true,
    defaultValue: null,
    identity: null,
    expression: null,
  },
}
const dropTable: StructureChange = { kind: "drop-table", relation: orders }
const rename: StructureChange = { kind: "rename-table", relation: orders, name: "sales" }

const stateOf = (ui: UiTest) => ui.app.state
const textOf = (ui: UiTest) => stateOf(ui).editor.vim.buffer.text
const messages = (ui: UiTest) => stateOf(ui).notifications.map(({ message }) => message)
const names = (ui: UiTest) =>
  stateOf(ui).buffers.list.map((buffer) => nameOf(contentOf(stateOf(ui), buffer).open))
const isListed = (ui: UiTest, name: string) =>
  stateOf(ui).schema.snapshot?.relations.some((one) => one.name === name)

/** The rows of `public.orders`, on a server of an engine that has forms. */
async function open(columns = 80, rows = 24): Promise<UiTest> {
  plan = samplePlan([sqlOfChange])
  const services = createFakeServices()
  const { profiles } = services.config
  profiles.items = profiles.items.map((profile) => ({ ...profile, engine: withForms.id }))
  const ui = openUiTest({ columns, rows, services })
  ui.app.run(() => openSample(ui.app))
  await ui.settle()
  return ui
}

/** Puts a table of the fake in place of `orders`, as the server does when it runs the SQL. */
function replaceOrders({ shop }: FakeServices, change: (relation: Relation) => Relation): void {
  const at = shop.tables.findIndex(({ relation }) => relation.name === "orders")
  const table = shop.tables[at]
  assert.ok(table)
  const { relation, detail, viewSql, rows } = table
  const changed = change(relation)
  const added = Math.max(0, changed.columns.length - relation.columns.length)
  const filled = rows.map((row) => [...row, ...Array<null>(added).fill(null)])
  shop.tables[at] = { relation: changed, detail, viewSql, rows: filled }
}

const withNote = (relation: Relation): Relation => ({
  ...relation,
  columns: [
    ...relation.columns,
    { ...fakeColumn("note", "text"), number: relation.columns.length + 1 },
  ],
})

/** Opens the review of a change. */
async function review(ui: UiTest, change: StructureChange): Promise<void> {
  const table = change.kind === "create-table" ? null : change.relation
  startChange(ui.app, table, (base) => openStructureReview(ui.app, base, change, null))
  await ui.settle()
  assert.notEqual(stateOf(ui).structureReview, null)
}

/** Changes the table on the server, then in the app. */
async function change(
  ui: UiTest,
  asked: StructureChange = addNote,
  onServer: () => void = () => replaceOrders(ui.services, withNote),
): Promise<void> {
  await review(ui, asked)
  onServer()
  ui.press("enter")
  await ui.settle()
}

const dropOnServer = (ui: UiTest) => () => {
  const { tables } = ui.services.shop
  tables.splice(
    tables.findIndex(({ relation }) => relation.name === "orders"),
    1,
  )
}
const renameOnServer = (ui: UiTest) => () =>
  replaceOrders(ui.services, (relation) => ({ ...relation, name: "sales" }))

/** Shows a tab of the results panel, and waits for what it reads. */
async function show(ui: UiTest, tab: "results" | "structure" | "relations"): Promise<void> {
  ui.update((state) => {
    showTab(state, tab)
    focusPanel(state, "results")
  })
  await ui.settle()
}

/** Types at the end of the SQL panel. */
async function type(ui: UiTest, text: string): Promise<void> {
  ui.update((state) => focusPanel(state, "sql"))
  ui.press("G", "A")
  ui.terminal.type(text)
  ui.press("escape", "escape")
  await ui.settle()
}

describe("a column that was added", () => {
  for (const [columns, rows] of sizes) {
    test(`is in the Structure tab, under the cursor, at ${columns}x${rows}`, async () => {
      const ui = await open(columns, rows)
      await show(ui, "structure")
      assert.doesNotMatch(ui.screen(), /note +text/)
      await change(ui)
      assert.match(ui.screen(), /note +text/)
      assert.match(currentItem(stateOf(ui).structure.list)?.label ?? "", /^note /)
    })

    test(`is in the Relations tab, at ${columns}x${rows}`, async () => {
      const ui = await open(columns, rows)
      await show(ui, "relations")
      // A short box only counts the last columns.
      const columnsOf = () => {
        const [center] = stateOf(ui).relations.diagram?.layout.boxes ?? []
        assert.equal(center?.relation.name, "orders")
        return center.listed.length + center.hiddenColumns
      }
      const before = columnsOf()
      await change(ui)
      assert.equal(columnsOf(), before + 1)
    })

    test(`is in the rows, which are read again by themselves, at ${columns}x${rows}`, async () => {
      const ui = await open(columns, rows)
      await change(ui)
      assert.ok(stateOf(ui).grid?.columns.some(({ name }) => name === "note"))
      assert.equal(stateOf(ui).run.failure, null)
      assert.deepEqual(messages(ui), ["public.orders is changed."])
    })
  }

  test("is suggested in the SQL panel", async () => {
    const ui = await open()
    await type(ui, " ")
    await change(ui)
    ui.update((state) => focusPanel(state, "sql"))
    ui.press("o")
    ui.terminal.type("select n")
    await ui.settle()
    ui.press("backspace", "backspace")
    ui.terminal.type(" * from orders where no")
    await ui.settle()
    const { popup } = stateOf(ui).completion
    assert.ok(popup?.suggestions.some(({ label }) => label === "note"))
  })

  test("is there when a read sent before the change is still on its way", async () => {
    const ui = await open()
    await show(ui, "structure")
    await review(ui, addNote)
    const { catalog, shop } = ui.services
    const { connection } = stateOf(ui).session
    assert.ok(connection)
    // The next read gives what was there before the change, and only once the later one ended.
    const old = shop.snapshot()
    const real = catalog.refresh.bind(catalog)
    let answer = () => {}
    let reads = 0
    catalog.refresh = (asked) => {
      reads++
      return reads > 1
        ? real(asked)
        : new Promise((resolve) => {
            answer = () => resolve(old)
          })
    }
    stateOf(ui).structureReview = null
    ui.press("R")
    assert.equal(stateOf(ui).schema.reading, true)
    startChange(ui.app, customers, (base) => openStructureReview(ui.app, base, addNote, null))
    while (stateOf(ui).structureReview?.plan == null) {
      await new Promise<void>((resolve) => setImmediate(resolve))
    }
    replaceOrders(ui.services, withNote)
    ui.press("enter")
    while (stateOf(ui).schema.reading) {
      await new Promise<void>((resolve) => setImmediate(resolve))
    }
    answer()
    await ui.settle()
    const shown = stateOf(ui).schema.snapshot?.relations.find(({ name }) => name === "orders")
    assert.ok(shown?.columns.some(({ name }) => name === "note"))
    assert.match(ui.screen(), /note +text/)
  })

  test("is in the next form, even before the tables are read again", async () => {
    const ui = await open()
    replaceOrders(ui.services, withNote)
    ui.services.catalog.pause()
    await show2(ui)
    const found: string[] = []
    startChange(ui.app, orders, ({ table }) => {
      found.push(...(table?.relation.columns ?? []).map(({ name }) => name))
    })
    ui.services.catalog.resume()
    await ui.settle()
    assert.ok(found.includes("note"))
  })

  /** Starts reading the tables, without waiting. */
  async function show2(ui: UiTest): Promise<void> {
    ui.update((state) => focusPanel(state, "schema"))
    ui.press("R")
    assert.equal(stateOf(ui).schema.reading, true)
  }
})

test("the cursor of the Structure tab goes to what is new or renamed, in its own section", async () => {
  const ui = await open()
  await show(ui, "structure")
  const constraint = { kind: "unique", name: null, columns: ["total"] } as const
  await change(ui, { kind: "add-constraint", relation: orders, constraint }, () =>
    replaceOrders(ui.services, (relation) => ({
      ...relation,
      uniqueKeys: [...relation.uniqueKeys, { name: "orders_total_key", columns: ["total"] }],
    })),
  )
  assert.equal(currentItem(stateOf(ui).structure.list)?.id, "constraints:orders_total_key")
  const to = { name: "sum", type: null, convertWith: null, nullable: null, defaultValue: null }
  await change(ui, { kind: "change-column", relation: orders, column: "total", to }, () =>
    replaceOrders(ui.services, (relation) => ({
      ...relation,
      columns: relation.columns.map((one) =>
        one.name === "total" ? { ...one, name: "sum" } : one,
      ),
    })),
  )
  assert.equal(currentItem(stateOf(ui).structure.list)?.id, "columns:sum")
})

test("the cursor of the Structure tab stays in its place after a drop", async () => {
  const ui = await open()
  await show(ui, "structure")
  const { list } = stateOf(ui).structure
  ui.update(() => goToEnd(list))
  const last = currentItem(list)?.id
  const drop: StructureChange = { kind: "drop-column", relation: orders, column: "currency" }
  await change(ui, drop, () =>
    replaceOrders(ui.services, (relation) => ({
      ...relation,
      columns: relation.columns.filter(({ name }) => name !== "currency"),
    })),
  )
  assert.doesNotMatch(ui.screen(), /currency/)
  assert.equal(currentItem(stateOf(ui).structure.list)?.id, last)
  assert.equal(stateOf(ui).structure.seek, null)
})

describe("the rows of the table", () => {
  for (const [columns, rows] of sizes) {
    test(`where something was typed, wait for R, at ${columns}x${rows}`, async () => {
      const ui = await open(columns, rows)
      await type(ui, " -- mine")
      const typed = textOf(ui)
      await show(ui, "results")
      assert.notEqual(stateOf(ui).grid, null)
      const runs = () =>
        ui.services.connections.current?.statements.filter((sql) => sql.includes("FROM")).length
      const before = runs()
      await change(ui)
      assert.equal(stateOf(ui).grid, null)
      assert.match(ui.screen(), /public\.orders has changed\. R reads its rows again\./)
      assert.equal(textOf(ui), typed)
      assert.equal(runs(), before)
      ui.press("R")
      await ui.settle()
      assert.ok(stateOf(ui).grid?.columns.some(({ name }) => name === "note"))
      assert.equal(textOf(ui), typed)
    })
  }

  test("behind another tab are read when the Results tab is shown", async () => {
    const ui = await open()
    await show(ui, "structure")
    await change(ui)
    assert.equal(stateOf(ui).grid, null)
    await show(ui, "results")
    assert.ok(stateOf(ui).grid?.columns.some(({ name }) => name === "note"))
  })

  test("in a query go too, and it never runs by itself", async () => {
    const ui = await open()
    ui.update((state) => {
      openObject(state, { kind: "query", title: "mine" }, "SELECT * FROM public.orders;")
      runOpened(ui.app)
    })
    await ui.settle()
    assert.notEqual(stateOf(ui).grid, null)
    await change(ui)
    assert.equal(stateOf(ui).grid, null)
    assert.match(ui.screen(), /public\.orders has changed\. R reads its rows again\./)
  })

  test("in a buffer that is not on the screen go too, and those of other tables stay", async () => {
    const ui = await open()
    ui.update(() => openTable(ui.app, customers))
    await ui.settle()
    const { grid } = stateOf(ui)
    assert.notEqual(grid, null)
    await change(ui)
    assert.equal(stateOf(ui).grid, grid)
    const [first] = stateOf(ui).buffers.list
    assert.ok(first)
    assert.equal(contentOf(stateOf(ui), first).grid, null)
    ui.update(() => openTable(ui.app, orders))
    await ui.settle()
    assert.ok(stateOf(ui).grid?.columns.some(({ name }) => name === "note"))
  })
})

describe("the buffer of a table", () => {
  test("that is dropped closes when nothing was typed", async () => {
    const ui = await open()
    ui.update(() => openTable(ui.app, customers))
    await ui.settle()
    await change(ui, dropTable, dropOnServer(ui))
    assert.deepEqual(names(ui), ["public.customers"])
    assert.equal(isListed(ui, "orders"), false)
  })

  test("that is dropped on the screen closes, and leaves an empty one", async () => {
    const ui = await open()
    await change(ui, dropTable, dropOnServer(ui))
    assert.deepEqual(names(ui), ["scratch"])
    assert.equal(textOf(ui), "")
    assert.deepEqual(messages(ui), ["public.orders is dropped."])
  })

  test("that is dropped stays as a scratch query when something was typed", async () => {
    const ui = await open()
    await type(ui, " -- mine")
    const typed = textOf(ui)
    await show(ui, "results")
    await change(ui, dropTable, dropOnServer(ui))
    assert.deepEqual(names(ui), ["scratch"])
    assert.equal(textOf(ui), typed)
    assert.match(ui.screen(), /public\.orders no longer exists\./)
    assert.deepEqual(messages(ui), ["public.orders is dropped."])
  })

  test("that is dropped behind a report does not close the report", async () => {
    const ui = await open()
    const [report] = ui.services.config.reports.items
    assert.ok(report)
    ui.app.run(() => openReport(ui.app, report))
    await ui.settle()
    await change(ui, dropTable, dropOnServer(ui))
    assert.notEqual(stateOf(ui).report.opened, null)
    assert.deepEqual(names(ui), ["scratch"])
    assert.equal(stateOf(ui).grid, null)
  })

  test("that is renamed is opened again under its new name", async () => {
    const ui = await open()
    await change(ui, rename, renameOnServer(ui))
    assert.deepEqual(names(ui), ["public.sales"])
    assert.match(textOf(ui), /FROM public\.sales;/)
    assert.notEqual(stateOf(ui).grid, null)
  })

  test("that is renamed behind another one is only closed", async () => {
    const ui = await open()
    ui.update(() => openTable(ui.app, customers))
    await ui.settle()
    await change(ui, rename, renameOnServer(ui))
    assert.deepEqual(names(ui), ["public.customers"])
  })

  test("that is renamed keeps what was typed, next to the new one", async () => {
    const ui = await open()
    await type(ui, " -- mine")
    await change(ui, rename, renameOnServer(ui))
    assert.deepEqual(names(ui), ["scratch", "public.sales"])
  })

  test("stays when nobody knows whether the table was dropped", async () => {
    const ui = await open()
    await review(ui, dropTable)
    ui.services.data.failNext(new ConnectionError("lost", "The connection was lost."))
    ui.press("enter")
    await ui.settle()
    assert.deepEqual(names(ui), ["public.orders"])
  })

  test("that is new is opened in the Structure tab", async () => {
    const ui = await open()
    const relation = { schema: "public", name: "shipments" }
    const create: StructureChange = { kind: "create-table", relation, columns: [], constraints: [] }
    await change(ui, create, () => {
      const { tables } = ui.services.shop
      const [table] = tables
      assert.ok(table)
      tables.push({ ...table, relation: { ...table.relation, ...relation, oid: 99_999 } })
    })
    assert.deepEqual(names(ui), ["public.orders", "public.shipments"])
    assert.equal(stateOf(ui).tab, "structure")
    assert.equal(stateOf(ui).focus, "results")
    assert.equal(stateOf(ui).structure.status, "ready")
    assert.equal(stateOf(ui).grid, null)
    await show(ui, "results")
    assert.notEqual(stateOf(ui).grid, null)
  })
})

test("redo brings nothing back, and the changes of other tables stay queued", async () => {
  const ui = await open()
  const edit = {
    column: "status",
    from: "paid",
    to: { kind: "value", value: "refunded" },
  } as const
  ui.update(({ queue }) => {
    queue.insert(customers)
    queue.update({ kind: "stored", relation: orders, key: [{ column: "id", value: "1" }] }, edit)
    queue.undo()
  })
  const before = stateOf(ui).queue.changes
  assert.equal(before.length, 1)
  await change(ui)
  await show(ui, "results")
  ui.press("ctrl+r")
  await ui.settle()
  assert.deepEqual(stateOf(ui).queue.changes, before)
  assert.equal(stateOf(ui).queue.undo(), false)
  assert.deepEqual(stateOf(ui).queue.changes, before)
})

describe("the history", () => {
  function entriesOf({ services }: UiTest): readonly HistoryEntry[] {
    const path = historyPath(services, { scope: "repo", name: "shop-local" })
    return readEntries(services.files.contents.get(path) ?? "")
  }

  /** What was added since the app opened its first table. */
  async function added(ui: UiTest, run: () => Promise<void>): Promise<string[]> {
    const before = entriesOf(ui).length
    await run()
    return entriesOf(ui)
      .slice(before)
      .filter(({ sql }) => !sql.startsWith("SELECT"))
      .map(({ outcome, detail, sql }) => `${outcome} ${detail}: ${sql}`)
  }

  /** Runs the SQL of a change that fails or is cancelled. */
  async function enter(ui: UiTest): Promise<void> {
    await review(ui, addNote)
    ui.press("enter")
    await ui.settle()
  }

  test("has the statements that change something, and no setting nor transaction", async () => {
    const ui = await open()
    plan = samplePlan([sqlOfChange, "CREATE UNIQUE INDEX a ON public.orders (id)"], {
      before: ["SET a = 1"],
      after: ["SET a = 2"],
    })
    assert.deepEqual(await added(ui, () => change(ui)), [
      `done ALTER TABLE: ${sqlOfChange}`,
      "done CREATE UNIQUE INDEX: CREATE UNIQUE INDEX a ON public.orders (id)",
    ])
  })

  test("has the one that failed, with what the server said", async () => {
    const ui = await open()
    plan = samplePlan([sqlOfChange, "SELECT 2", "SELECT 3"])
    const error = new PgError({ severity: "ERROR", code: "42701", message: "already\nexists" })
    const message = "already exists. Nothing was changed."
    ui.services.data.structureFailure = { ok: false, message, statement: 1, kept: 0, error }
    assert.deepEqual(await added(ui, () => enter(ui)), [`failed already exists: ${sqlOfChange}`])
  })

  test("has the change when a setting or the commit is what failed", async () => {
    for (const statement of [0, null]) {
      const ui = await open()
      const message = "No. Nothing was changed."
      ui.services.data.structureFailure = { ok: false, message, statement, kept: 0, error: null }
      assert.deepEqual(await added(ui, () => enter(ui)), [`failed ${message}: ${sqlOfChange}`])
    }
  })

  test("has what stays of a plan, then what failed", async () => {
    const ui = await open()
    plan = samplePlan([sqlOfChange, "DROP INDEX a", "DROP INDEX b"], { transaction: false })
    const message = "No. 1 statement of 3 had run, and what it changed stays."
    ui.services.data.structureFailure = { ok: false, message, statement: 2, kept: 1, error: null }
    assert.deepEqual(await added(ui, () => enter(ui)), [
      `done ALTER TABLE: ${sqlOfChange}`,
      `failed ${message}: DROP INDEX a`,
    ])
  })

  test("has a change that was cancelled, and none that was refused before it was sent", async () => {
    const ui = await open()
    const cancel = async () => {
      await review(ui, addNote)
      ui.services.data.pause()
      ui.press("enter")
      await new Promise<void>((resolve) => setImmediate(resolve))
      ui.press("escape")
      await ui.settle()
      ui.services.data.resume()
    }
    assert.deepEqual(await added(ui, cancel), [`cancelled : ${sqlOfChange}`])
    stateOf(ui).structureReview = null
    ui.services.data.failNext(new RefusedError("This profile is read-only. Nothing was changed."))
    assert.deepEqual(await added(ui, () => enter(ui)), [])
  })

  test("has nothing of a connection from a URL", async () => {
    const ui = await open()
    ui.update((state) => {
      assert.ok(state.profile !== null)
      state.profile = { ...state.profile, scope: null }
    })
    const files = [...ui.services.files.contents.values()]
    await change(ui)
    assert.deepEqual([...ui.services.files.contents.values()], files)
  })
})
