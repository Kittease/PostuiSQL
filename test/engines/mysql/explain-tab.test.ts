// The Explain tab with what MySQL and MariaDB answer.
import assert from "node:assert/strict"
import { test } from "node:test"
import type { ReadPlan } from "../../../src/core/plan.ts"
import { readJson } from "../../../src/engines/mariadb/explain-json.ts"
import { readTree } from "../../../src/engines/mysql/explain-tree.ts"
import { planOf } from "../../../src/engines/mysql/plan-steps.ts"
import { focusPanel } from "../../../src/ui/actions.ts"
import { showPlan } from "../../../src/ui/explain/explain.ts"
import { openUiTest } from "../../helpers/ui.ts"

const sql = "SELECT * FROM orders o JOIN customers c ON c.id = o.customer_id ORDER BY o.total"

const tree = `-> Sort: o.total  (actual time=4..5 rows=50 loops=1)
    -> Nested loop inner join  (cost=22.2 rows=50) (actual time=0.5..3 rows=50 loops=1)
        -> Index lookup on c using customers_city (city = 'city 1')  (cost=4.75 rows=25) (actual time=0.5..1 rows=25 loops=1)
        -> Index lookup on o using orders_customer (customer_id = c.id)  (cost=0.508 rows=2) (actual time=0.01..0.04 rows=40 loops=25)
`

const json = `{"query_block": {"select_id": 1, "cost": 0.5, "filesort": {"sort_key": "o.total",
  "temporary_table": {"nested_loop": [
    {"table": {"table_name": "c", "access_type": "ALL", "rows": 500, "cost": 0.1}},
    {"table": {"table_name": "o", "access_type": "ref", "key": "orders_customer", "rows": 2, "cost": 0.4}}
  ]}}}}`

/**
 * The Explain tab with a plan, and what finds one of its lines by how it starts, without the borders and
 * what is beside them. The end of a deep label is cut at 80 columns.
 */
async function show(size: { columns: number; rows: number }, read: ReadPlan, analyzed: boolean) {
  const ui = openUiTest(size)
  await ui.settle()
  ui.update((state) => {
    focusPanel(state, "results")
    showPlan(state, state.buffers.active, sql, analyzed, read)
  })
  const lines = () => ui.terminal.screen().map((line) => line.split("│").at(-2)?.trim() ?? "")
  return {
    ui,
    line: (start: string, skip = 0) =>
      lines()
        .filter((line) => line.startsWith(start))
        .at(skip) ?? "",
  }
}

for (const size of [
  { columns: 80, rows: 24 },
  { columns: 160, rows: 50 },
]) {
  const at = `at ${size.columns}x${size.rows}`

  test(`a measured tree of MySQL has its times and its rows, ${at}`, async () => {
    const plan = { planningMs: null, executionMs: null, details: [] }
    const plans = [{ root: planOf(readTree(tree)), ...plan }]
    const { ui, line } = await show(size, { text: tree, plans }, true)
    assert.match(line("Total"), /^Total 5\.00 ms · SELECT/)
    assert.match(line("Node"), /Time +plan→actual$/)
    assert.match(line("Sort: o.total"), /\*?5\.00 ms +→50$/)
    assert.match(line("Nested loop"), / 3\.00 ms +50→50$/)
    assert.match(line("Index looku", 1), / 1\.00 ms +!2→40$/)
    assert.doesNotMatch(ui.screen(), /null|NaN|undefined/)
    ui.press("j", "j", "enter")
    // The whole step, whose end is cut in the panel.
    assert.match(ui.screen(), /Step: Index lookup on c using customers_city/)
    assert.match(ui.screen(), /Cost: 4\.75/)
  })

  test(`a plan of MariaDB that was not measured has its costs and its rows, ${at}`, async () => {
    const plans = [readJson(json, { kind: "select", limited: false })]
    const { ui, line } = await show(size, { text: json, plans }, false)
    assert.match(line("Total"), /^Total cost 0\.50 · only planned · SELECT/)
    assert.match(line("Node"), /Cost +Rows$/)
    assert.match(line("Sort: o.total"), /^Sort: o\.total/)
    assert.match(line("Table scan"), / 0\.10 +500$/)
    assert.match(line("Index look"), / 0\.40 +2$/)
    assert.doesNotMatch(ui.screen(), /null|NaN|undefined| ms/)
  })
}
