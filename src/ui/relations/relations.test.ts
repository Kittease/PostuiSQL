import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { openUiTest, type UiTest } from "../../../test/helpers/ui.ts"
import { createFakeServices, type FakeServices } from "../../core/fakes/index.ts"
import { openObject, showTab } from "../actions.ts"
import { openSample } from "../demo.ts"
import { darkTheme } from "../theme.ts"

// Update the snapshots with: node --test --test-update-snapshots src/ui/relations/relations.test.ts
const asText = { serializers: [(value: string) => value] }

const orders = { schema: "public", name: "orders" }

/** Presses keys, written as for a binding, then waits for what they started. */
async function go(ui: UiTest, keys: string): Promise<void> {
  ui.press(...keys.split(" "))
  await ui.settle()
}

/** The sample, `orders`, with its Relations tab, which has the focus. */
async function openRelations(
  options: { columns?: number; rows?: number; services?: FakeServices } = {},
): Promise<UiTest> {
  const ui = openUiTest({ columns: 160, rows: 50, ...options })
  await ui.settle()
  ui.app.run(() => openSample(ui.app))
  await ui.settle()
  await go(ui, "[")
  assert.equal(ui.app.state.tab, "relations")
  return ui
}

/** The panel alone, so that no other panel nor hint changes a snapshot. */
function panel(ui: UiTest): string {
  const at = ui.terminal.find("─ 6 ")
  assert.ok(at)
  const lines = ui.terminal.screen().slice(at.y)
  const end = lines.findIndex((line) => line.charAt(at.x - 1) === "╰")
  return lines
    .slice(0, end + 1)
    .map((line) => line.slice(at.x - 1))
    .join("\n")
}

/** The names of the tables that are drawn. */
function tables(ui: UiTest): string[] {
  const boxes = ui.app.state.relations.diagram?.layout.boxes ?? []
  return boxes.map((box) => box.relation.name)
}

/** The name in the box with a thick border: there is one at most. */
function focused(ui: UiTest): string {
  const names = [...ui.screen().matchAll(/┏━ (\S+) ━/g)].map((match) => match[1] ?? "")
  assert.ok(names.length <= 1, names.join())
  return names[0] ?? ""
}

/** The first line of the tab: the table in the centre, and the depth. */
function title(ui: UiTest): string {
  return /│ (\S+ · depth \d+)/.exec(ui.screen())?.[1] ?? ""
}

const message = (ui: UiTest) => ui.app.state.notifications.at(-1)?.message ?? ""

for (const [columns, rows] of [
  [80, 24],
  [160, 50],
] as const) {
  describe(`at ${columns}x${rows}`, () => {
    test("draws the tables around the open one, then those one foreign key further", async (t) => {
      const ui = await openRelations({ columns, rows })
      t.assert.snapshot(panel(ui), asText)
      await go(ui, "] d")
      t.assert.snapshot(panel(ui), asText)
    })
  })
}

test("at 80x24, a zoomed panel has room for both sides", async (t) => {
  const ui = await openRelations({ columns: 80, rows: 24 })
  assert.match(ui.screen(), /public\.orders · 1 table hidden ─╯/)
  await go(ui, "+")
  assert.deepEqual(tables(ui), ["orders", "customers", "order_items"])
  t.assert.snapshot(panel(ui), asText)
})

test("lines join the columns of the foreign keys, with the arrow at the referenced one", async () => {
  const ui = await openRelations()
  assert.match(ui.screen(), /│ id +pk │◀─+┃ customer_id fk ┃/)
  assert.match(ui.screen(), /┃ id +pk ┃◀─+│ order_id +fk │/)
})

test("h, j, k and l move between the boxes, with counts, and stop at the last one", async () => {
  const ui = await openRelations()
  await go(ui, "] d")
  assert.equal(focused(ui), "orders")
  for (const [keys, name] of [
    ["h", "customers"],
    ["h", "customers"],
    ["l", "orders"],
    ["j", "products"],
    ["j", "products"],
    ["k", "orders"],
    ["l", "order_items"],
    ["j", "order_items"],
    ["2 h", "customers"],
    ["9 9 9 9 9 9 9 9 9 l", "order_items"],
    ["left", "orders"],
    ["down", "products"],
    ["right", "order_items"],
  ] as const) {
    await go(ui, keys)
    assert.equal(focused(ui), name, keys)
    assert.match(ui.screen(), new RegExp(` public\\.${name} ─╯`))
  }
})

test("the lines of the table with the focus stand out", async () => {
  const ui = await openRelations()
  const colorOfArrow = (column: string) => {
    const at = ui.terminal.find(column)
    assert.ok(at)
    const row = ui.terminal.screen()[at.y] ?? ""
    return ui.terminal.cell(row.indexOf("◀", 40), at.y).fg
  }
  await go(ui, "l")
  assert.equal(colorOfArrow("customer_id"), darkTheme.muted)
  await go(ui, "2 h")
  assert.equal(colorOfArrow("customer_id"), darkTheme.focus)
})

test("Enter puts the table in the centre, and keeps the tab and what is open", async () => {
  const ui = await openRelations()
  assert.equal(title(ui), "public.orders · depth 1")
  await go(ui, "l")
  await go(ui, "enter")
  assert.equal(title(ui), "public.order_items · depth 1")
  assert.deepEqual(tables(ui), ["order_items", "orders", "products"])
  assert.equal(focused(ui), "order_items")
  assert.equal(ui.app.state.tab, "relations")
  assert.deepEqual(ui.app.state.open, { kind: "table", relation: orders })
  assert.match(ui.screen(), /5 SQL · orders/)
})

test("]d and [d change the depth, between 1 and that of the farthest table", async () => {
  const ui = await openRelations()
  await go(ui, "[ d")
  assert.equal(message(ui), "The depth is already 1.")
  await go(ui, "7 ] d")
  assert.equal(title(ui), "public.orders · depth 2")
  assert.deepEqual(tables(ui), ["orders", "customers", "order_items", "products"])
  await go(ui, "] d")
  assert.equal(message(ui), "There is no table further away.")
  assert.equal(title(ui), "public.orders · depth 2")
  await go(ui, "j")
  await go(ui, "9 [ d")
  assert.equal(title(ui), "public.orders · depth 1")
  assert.equal(focused(ui), "orders", "the table with the focus is no longer there")
})

test("gd opens the table with the focus, and shows the rows of the one that is open", async () => {
  const ui = await openRelations()
  await go(ui, "g d")
  assert.equal(ui.app.state.tab, "results")
  assert.equal(ui.app.state.focus, "results")
  await go(ui, "[")
  await go(ui, "h")
  await go(ui, "g d")
  const { open, editor } = ui.app.state
  assert.deepEqual(open, { kind: "table", relation: { schema: "public", name: "customers" } })
  assert.equal(editor.vim.buffer.text, "SELECT * FROM public.customers;")
  assert.equal(ui.app.state.tab, "results")
  assert.equal(ui.app.state.focus, "results")
  assert.ok(ui.app.state.grid?.columns.some((column) => column.name === "email"))
  await go(ui, "[")
  assert.equal(title(ui), "public.customers · depth 1")
  // Each table has its buffer: the way back leads to the diagram it was opened from.
  await go(ui, "ctrl+o")
  assert.equal(ui.app.state.tab, "relations")
  assert.equal(title(ui), "public.orders · depth 1")
})

test("another table starts in the centre, and so does the first one when it is open again", async () => {
  const ui = await openRelations()
  await go(ui, "2 ] d")
  await go(ui, "h")
  await go(ui, "enter")
  await go(ui, "] ]")
  await go(ui, "[")
  assert.equal(title(ui), "public.customers · depth 2", "after a look at another tab")
  ui.update((state) =>
    openObject(state, { kind: "table", relation: { schema: "public", name: "products" } }),
  )
  ui.update((state) => openObject(state, { kind: "table", relation: orders }))
  ui.update((state) => showTab(state, "relations"))
  assert.equal(title(ui), "public.orders · depth 1")
})

test("[[ and ]] go to the tabs around, since [ and ] start other keys here", async () => {
  const ui = await openRelations()
  await go(ui, "]")
  assert.equal(ui.app.state.tab, "relations")
  await go(ui, "]")
  assert.equal(ui.app.state.tab, "results")
  await go(ui, "[")
  await go(ui, "[ [")
  assert.equal(ui.app.state.tab, "explain")
  await go(ui, "]")
  await go(ui, "2 [ [")
  assert.equal(ui.app.state.tab, "chart")
})

test("a table without foreign keys is alone, and says so", async () => {
  const ui = await openRelations()
  ui.update((state) => {
    openObject(state, { kind: "table", relation: { schema: "audit", name: "events" } })
    showTab(state, "relations")
  })
  assert.match(ui.screen(), /audit\.events · depth 1 {2}no foreign keys in or out/)
  assert.equal(focused(ui), "events")
})

test("follows the tables when they are read again", async () => {
  const services = createFakeServices()
  const ui = await openRelations({ services })
  await go(ui, "l")
  await go(ui, "enter")
  const { tables: stored } = services.shop
  stored.splice(
    stored.findIndex(({ relation }) => relation.name === "order_items"),
    1,
  )
  await go(ui, "g 2")
  await go(ui, "R")
  assert.deepEqual(tables(ui), ["orders", "customers"], "the centre is gone: back to the open one")
})

test("says why there is no diagram", async () => {
  const services = createFakeServices()
  const ui = await openRelations({ services })
  const showOf = (name: string) =>
    ui.update((state) => {
      openObject(state, { kind: "table", relation: { schema: "public", name } })
      showTab(state, "relations")
    })
  showOf("gone")
  assert.match(ui.screen(), /public\.gone was not there when the tables were read\./)
  // Without a diagram, the keys are those of every tab.
  await go(ui, "]")
  assert.equal(ui.app.state.tab, "results")
  showOf("orders")
  for (const [status, text] of [
    ["loading", /Reading the tables…/],
    ["failed", /The tables could not be read\. Refresh the Schema panel/],
    ["disconnected", /The tables linked by foreign keys will appear here/],
  ] as const) {
    ui.update(({ schema }) => {
      schema.snapshot = null
      schema.status = status
    })
    assert.match(ui.screen(), text)
  }
})
