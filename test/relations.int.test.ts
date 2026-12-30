// The Relations tab on a copy of the seed, through the real services.
import assert from "node:assert/strict"
import { writeFileSync } from "node:fs"
import { test } from "node:test"
import { createTestDatabase } from "./helpers/db.ts"
import { createTestProject, type TestInterface } from "./helpers/interface.ts"

const db = createTestDatabase()
const { hostname, port } = new URL(db.url())
const project = createTestProject(
  `[profiles.seed]\nhost = "${hostname}"\nport = ${port}\ndatabase = "${db.name}"\nuser = "postuisql"\n`,
)
// The password of the role of the development server is its name.
writeFileSync(project.pgpass, `${hostname}:${port}:*:postuisql:postuisql\n`, { mode: 0o600 })

/** Opens `orders` from the Schema panel, then its Relations tab. */
async function openOrders(size: { columns: number; rows: number }): Promise<TestInterface> {
  const ui = await project.open(size)
  await ui.press("enter")
  await ui.press("g", "2", "/", ..."orders", "enter", "enter")
  await ui.press("[")
  assert.equal(ui.app.state.tab, "relations")
  assert.deepEqual(ui.app.state.notifications, [])
  return ui
}

function tables(ui: TestInterface): string[] {
  const boxes = ui.app.state.relations.diagram?.layout.boxes ?? []
  return boxes.map((box) => box.relation.name)
}

test("shows the tables linked to `orders`, joined at the right columns", async (t) => {
  const ui = await openOrders({ columns: 160, rows: 50 })
  t.after(ui.finish)
  assert.deepEqual(tables(ui), ["orders", "customers", "order_items", "order_lines"])
  assert.match(ui.screen(), /│ id +pk │◀─+┃ customer_id fk ┃/)
  assert.match(ui.screen(), /┃ id +pk ┃◀[─┬]+│ order_id +fk │/)
})

test("a greater depth adds the tables behind them, on both sizes", async (t) => {
  const ui = await openOrders({ columns: 160, rows: 50 })
  t.after(ui.finish)
  await ui.press("]", "d")
  const all = [
    "orders",
    "customers",
    "order_items",
    "order_lines",
    "products",
    "order_line_returns",
  ]
  assert.deepEqual(tables(ui), all)
  assert.doesNotMatch(ui.screen(), /hidden/)
  ui.terminal.resize(80, 24)
  assert.match(ui.screen(), /public\.orders · depth 2/)
  const shown = tables(ui).length
  assert.ok(shown >= 2 && shown < all.length)
  assert.match(ui.screen(), new RegExp(` ${all.length - shown} tables hidden ─╯`))
})

test("gd shows the rows of the table with the focus, which is then the centre", async (t) => {
  const ui = await openOrders({ columns: 160, rows: 50 })
  t.after(ui.finish)
  await ui.press("h", "g", "d")
  const { state } = ui.app
  assert.deepEqual([state.tab, state.focus], ["results", "results"])
  assert.equal(state.editor.vim.buffer.text, "SELECT * FROM public.customers;")
  assert.deepEqual(
    state.grid?.columns.slice(0, 3).map((column) => column.name),
    ["id", "external_id", "email"],
  )
  assert.match(ui.screen(), /row 1 of /)
  await ui.press("[")
  assert.match(ui.screen(), /public\.customers · depth 1/)
  assert.deepEqual(tables(ui), ["customers", "orders"])
})
