// The Relations tab on a copy of the seed, through the real services.
import assert from "node:assert/strict"
import { writeFileSync } from "node:fs"
import { test } from "node:test"
import { openObject, showTab } from "../src/ui/actions.ts"
import { createTestDatabase } from "./helpers/db.ts"
import { createTestProject, type TestInterface } from "./helpers/interface.ts"

const db = createTestDatabase()
const { hostname, port } = new URL(db.url())
const project = createTestProject(
  `[profiles.seed]\nhost = "${hostname}"\nport = ${port}\ndatabase = "${db.name}"\nuser = "postuisql"\n`,
)
// The password of the role of the development server is its name.
writeFileSync(project.pgpass, `${hostname}:${port}:*:postuisql:postuisql\n`, { mode: 0o600 })

/** The Relations tab of `orders`, with the focus. */
async function openOrders(size: { columns: number; rows: number }): Promise<TestInterface> {
  const ui = await project.open(size)
  await ui.press("enter")
  const { state } = ui.app
  openObject(state, { kind: "table", relation: { schema: "public", name: "orders" } })
  showTab(state, "relations")
  await ui.press("g", "6")
  assert.deepEqual(state.notifications, [])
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
