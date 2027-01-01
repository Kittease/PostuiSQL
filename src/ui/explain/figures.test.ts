// The Explain tab with the plan of an engine that tells less than PostgreSQL.
import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { openUiTest, type UiTest } from "../../../test/helpers/ui.ts"
import { focusPanel } from "../actions.ts"
import { showPlan } from "./explain.ts"
import { amountOf, describeNode, figuresOf, rowCountsOf, rowsOf, summaryOf } from "./plan-rows.ts"
import { type BareNode, barePlan } from "./testing.ts"

// Update the snapshots with: node --test --test-update-snapshots src/ui/explain/figures.test.ts
const asText = { serializers: [(value: string) => value] }

const sql = "select o.id from orders o order by o.total"
const sizes = [
  [80, 24],
  [160, 50],
] as const

/** As SQLite explains a statement: steps without a figure. */
const steps: BareNode = {
  label: "QUERY PLAN",
  below: [{ label: "SCAN orders" }, { label: "USE TEMP B-TREE FOR ORDER BY" }],
}

/** The Explain tab with a plan, given as an engine gives it. */
async function show(
  root: BareNode,
  { columns = 80, rows = 24, analyzed = false } = {},
): Promise<UiTest> {
  const ui = openUiTest({ columns, rows })
  await ui.settle()
  ui.update((state) => {
    focusPanel(state, "results")
    showPlan(state, state.buffers.active, sql, analyzed, barePlan(root))
  })
  return ui
}

const line = (ui: UiTest, pattern: RegExp) =>
  ui.terminal.screen().find((text) => pattern.test(text)) ?? ""

/** The rows of the plan in the panel, without its borders. */
const inPanel = (text: string) => text.split("│").at(-2)?.trim() ?? ""

for (const [columns, rows] of sizes) {
  test(`a plan without a figure has no column but the nodes, at ${columns}x${rows}`, async (t) => {
    const ui = await show(steps, { columns, rows })
    t.assert.snapshot(ui.screen(), asText)
    assert.equal(inPanel(line(ui, /│ Node /)), "Node")
    assert.equal(inPanel(line(ui, /SCAN orders/)), "SCAN orders")
    assert.match(line(ui, /Only planned/), /│ Only planned · select/)
    assert.doesNotMatch(ui.screen(), /Total|Cost|Rows|null|NaN|own ░ below/)
  })

  test(`a plan with rows and no cost has the column of the rows only, at ${columns}x${rows}`, async () => {
    const root = { label: "Sort", expected: 1200, below: [{ label: "Scan" }] }
    const ui = await show(root, { columns, rows })
    assert.match(inPanel(line(ui, /│ Node /)), /^Node {2,}Rows$/)
    assert.match(inPanel(line(ui, /│ Sort /)), /^Sort {2,}1\.2k$/)
    assert.equal(inPanel(line(ui, /│ {3}Scan /)), "Scan")
  })

  test(`a plan with costs and no rows has their bars, at ${columns}x${rows}`, async () => {
    const root = { label: "Sort", cost: 20, below: [{ label: "Scan", cost: 15 }] }
    const ui = await show(root, { columns, rows })
    assert.match(line(ui, /Total/), /Total cost 20\.00 · only planned/)
    assert.match(inPanel(line(ui, /│ Node /)), /^Node .*Cost$/)
    assert.match(inPanel(line(ui, /│ Sort /)), /^Sort +█+░+ +20$/)
  })
}

test("a measured plan says so when it has no time, and leaves out a planning time it lacks", async () => {
  const counted = await show({ label: "Scan", rows: 7 }, { analyzed: true })
  assert.match(line(counted, /Measured/), /│ Measured · select/)
  assert.match(inPanel(line(counted, /│ Scan /)), /^Scan +→7$/)
  const timed = await show({ label: "Scan", ms: 2 }, { analyzed: true })
  assert.match(line(timed, /Total/), /Total 2\.00 ms · select/)
})

test("a node without time does not show its cost among times", async () => {
  const root = { label: "Join", ms: 4, below: [{ label: "Lookup", cost: 900 }] }
  const ui = await show(root, { analyzed: true })
  assert.equal(inPanel(line(ui, /Lookup/)), "Lookup")
  const [join, lookup] = rowsOf(barePlan(root).plans).rows
  assert.deepEqual([join?.all, lookup?.all, lookup?.own], [1, 0, 0])
})

describe("what is said of a node", () => {
  const only = (root: BareNode) => {
    const row = rowsOf(barePlan(root).plans).rows.at(0)
    assert.ok(row)
    return row
  }

  test("nothing is made up for what is not known", () => {
    const row = only({ label: "SCAN orders" })
    assert.deepEqual(figuresOf([row]), { amount: null, counts: false })
    assert.equal(summaryOf(row), "")
    assert.equal(rowCountsOf(row.node), "")
    assert.equal(describeNode(row), "Nothing more is known of this node.")
  })

  test("what is known is said alone", () => {
    const planned = only({ label: "Scan", cost: 12.5 })
    assert.equal(summaryOf(planned), "cost 12.50")
    assert.equal(describeNode(planned), "Cost: 12.50")
    const counted = only({ label: "Scan", rows: 7 })
    assert.equal(summaryOf(counted), "")
    assert.equal(describeNode(counted), "Rows: 7 read\nLoops: 1")
  })

  test("a cost below one keeps the digits that matter", () => {
    const written = (cost: number) => {
      const row = only({ label: "Scan", cost })
      return [amountOf(row.node), summaryOf(row)]
    }
    assert.deepEqual(written(0), ["0", "cost 0.00"])
    assert.deepEqual(written(0.0028208), ["0.0028", "cost 0.0028"])
    assert.deepEqual(written(0.508), ["0.51", "cost 0.51"])
    assert.deepEqual(written(0.996), ["1", "cost 1.00"])
    assert.deepEqual(written(12.5), ["13", "cost 12.50"])
  })

  test("its label can hold what would disturb the terminal", async () => {
    const ui = await show({ label: "SCAN a\u001b[2Jb" })
    assert.match(ui.screen(), /SCAN a\\x1b\[2Jb/)
  })
})
