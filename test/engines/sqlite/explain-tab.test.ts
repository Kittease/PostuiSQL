// The Explain tab with what a real SQLite file answers.
import assert from "node:assert/strict"
import { test } from "node:test"
import { readPlan } from "../../../src/engines/sqlite/explain.ts"
import { focusPanel } from "../../../src/ui/actions.ts"
import { showPlan } from "../../../src/ui/explain/explain.ts"
import { withFile } from "../../helpers/sqlite.ts"
import { openUiTest } from "../../helpers/ui.ts"

const tables = `
  CREATE TABLE customers (id INTEGER PRIMARY KEY, city TEXT);
  CREATE TABLE orders (id INTEGER PRIMARY KEY, customer_id INT, total REAL);
  CREATE INDEX orders_customer ON orders (customer_id);
`
const sql = `SELECT id FROM orders
  WHERE customer_id IN (SELECT id FROM customers WHERE city = 'x') ORDER BY total`

for (const [columns, rows] of [
  [80, 24],
  [160, 50],
] as const) {
  test(`the steps are a tree, without a cost or a time, at ${columns}x${rows}`, async () => {
    await withFile(tables, async (connection) => {
      const read = await readPlan(connection, sql, { analyze: false })
      const ui = openUiTest({ columns, rows })
      await ui.settle()
      ui.update((state) => {
        focusPanel(state, "results")
        showPlan(state, state.buffers.active, sql, false, read)
      })
      /** The panel, without its borders and what is beside it. */
      const lines = ui.terminal.screen().map((line) => line.split("│").at(-2)?.trimEnd() ?? "")
      const search = "SEARCH orders USING INDEX orders_customer (customer_id=?)"
      const top = lines.findIndex((line) => line.startsWith(" Only planned · SELECT id"))
      assert.deepEqual(lines.slice(top + 1, top + 7), [
        " Node",
        " QUERY PLAN",
        columns === 80 ? `   ${search.slice(0, 47)}…` : `   ${search}`,
        "   LIST SUBQUERY 1",
        "     SCAN customers",
        "   USE TEMP B-TREE FOR ORDER BY",
      ])
      assert.doesNotMatch(ui.screen(), /Cost|Time|Total|null|NaN/)
      ui.press("j", "enter")
      // The whole step, which wraps when there is no room.
      assert.match(ui.screen(), /Step: SEARCH orders USING INDEX orders_customer/)
      assert.match(ui.screen(), /\(customer_id=\?\)/)
      ui.press("escape", "y")
      await ui.settle()
      assert.equal(ui.services.clipboard.text, read.text)
    })
  })
}
