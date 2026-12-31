import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { describe, test } from "node:test"
import { parseExplain } from "../../engines/postgresql/explain.ts"
import {
  amountOf,
  describeNode,
  labelOf,
  type PlanRow,
  rowCountsOf,
  rowsOf,
  summaryOf,
  totalMs,
  writeMs,
} from "./plan-rows.ts"
import { planText, type SampleNode } from "./testing.ts"

function fixture(name: string): PlanRow[] {
  const url = new URL(`../../../test/fixtures/explain/${name}.json`, import.meta.url)
  return nodesIn(readFileSync(url, "utf8"))
}

function nodesIn(text: string): PlanRow[] {
  return rowsOf(parseExplain(text)).rows.filter((row) => row !== null)
}

function only(node: SampleNode): PlanRow {
  const [row] = nodesIn(planText(node))
  assert.ok(row !== undefined)
  return row
}

const label = (type: string, more: Record<string, string>) =>
  labelOf(only({ type, more: new Map(Object.entries(more)) }).node)

test("times keep the digits that matter", () => {
  const times = [0, 0.004, 0.0994, 0.0996, 2.424, 9.994, 9.996, 999.94, 999.96, 83_456]
  assert.deepEqual(times.map(writeMs), [
    "0.00 ms",
    "0.004 ms",
    "0.099 ms",
    "0.10 ms",
    "2.42 ms",
    "9.99 ms",
    "10.0 ms",
    "999.9 ms",
    "1.00 s",
    "83.46 s",
  ])
})

test("nodes are named as EXPLAIN names them in text", () => {
  assert.equal(label("Hash Join", { "Join Type": "Inner" }), "Hash Join")
  assert.equal(label("Hash Join", { "Join Type": "Left" }), "Hash Left Join")
  assert.equal(label("Nested Loop", { "Join Type": "Anti" }), "Nested Loop Anti Join")
  assert.equal(label("Aggregate", { Strategy: "Plain" }), "Aggregate")
  assert.equal(label("Aggregate", { Strategy: "Hashed" }), "HashAggregate")
  assert.equal(
    label("Aggregate", { Strategy: "Sorted", "Partial Mode": "Finalize" }),
    "Finalize GroupAggregate",
  )
  assert.equal(
    label("ModifyTable", { Operation: "Update", "Relation Name": "orders", Alias: "orders" }),
    "Update on orders",
  )
  assert.equal(
    label("Index Scan", { "Index Name": "orders_pkey", "Relation Name": "orders", Alias: "o" }),
    "Index Scan using orders_pkey on orders o",
  )
  assert.equal(
    label("CTE Scan", { "Subplan Name": "SubPlan 1", Alias: "paid" }),
    "SubPlan 1: CTE Scan on paid",
  )
  assert.equal(label("Seq Scan", { "Relation Name": "a\u001bb" }), "Seq Scan on a\\x1bb")
})

describe("the bars", () => {
  const near = (actual: number | undefined, expected: number) =>
    assert.ok(Math.abs((actual ?? -1) - expected) < 1e-9, `${actual} is not ${expected}`)

  test("show the time of a node, with and without those below it", () => {
    const rows = fixture("hash-join")
    assert.deepEqual(
      rows.map(({ depth }) => depth),
      [0, 1, 1, 2],
    )
    near(rows[0]?.all, 1)
    near(rows[1]?.all, 2.424 / 4.436)
    near(
      rows.reduce((sum, { own }) => sum + own, 0),
      1,
    )
  })

  test("show the cost when nothing was measured", () => {
    const text = planText({
      type: "Limit",
      cost: 5,
      loops: null,
      below: [{ type: "Seq Scan", cost: 20, loops: null }],
    })
    const [limit, scan] = nodesIn(text)
    assert.deepEqual([limit?.all, limit?.own, scan?.all, scan?.own], [0.25, 0, 1, 1])
    assert.equal(totalMs([limit ?? null]), null)
    assert.equal(amountOf(only({ type: "Sort", cost: 1234, loops: null }).node), "1.2k")
  })

  test("are empty for a plan that took no time", () => {
    const row = only({ type: "Result", ms: 0 })
    assert.deepEqual([row.all, row.own], [0, 0])
  })
})

test("several queries have a title each, and a total together", () => {
  const plans = parseExplain(planText({ type: "Result", ms: 2 }, { type: "Seq Scan", ms: 3 }))
  const { items, rows } = rowsOf(plans)
  assert.deepEqual(
    items.map(({ label, kind }) => `${kind} ${label}`),
    ["header Query 1 of 2", "item Result", "header Query 2 of 2", "item Seq Scan"],
  )
  assert.equal(rows[0], null)
  assert.equal(totalMs(rows), 5)
})

describe("what is said of a node", () => {
  test("the slowest one, a wrong estimate and the loops", () => {
    const [root, inner] = nodesIn(
      planText({
        type: "Nested Loop",
        ms: 10,
        below: [{ type: "Seq Scan", ms: 0.009, loops: 1000, expected: 2, rows: 140 }],
      }),
    )
    assert.ok(root !== undefined && inner !== undefined)
    assert.equal(summaryOf(root), "1.00 ms (10%) of its own")
    assert.equal(
      summaryOf(inner),
      "slowest node: 9.00 ms (90%) of its own · 70× more rows than expected · 1,000 loops",
    )
    assert.equal(rowCountsOf(inner.node), "2→140")
    assert.match(
      describeNode(inner),
      /^Rows: 2 expected, 140 read on average in each loop: 70× more rows than expected$/m,
    )
  })

  test("fewer rows than expected", () => {
    const row = only({ type: "Seq Scan", expected: 5000, rows: 0 })
    assert.match(summaryOf(row), /5\.0k× fewer rows than expected/)
  })

  test("a node that never ran, and one that was only planned", () => {
    const never = only({ type: "Seq Scan", loops: 0, rows: 0, expected: 7 })
    assert.equal(amountOf(never.node), "never ran")
    assert.equal(rowCountsOf(never.node), "7")
    assert.equal(summaryOf(never), "this node was never needed")
    const planned = only({ type: "Seq Scan", loops: null, cost: 1234.5 })
    assert.equal(summaryOf(planned), "cost 0.00..1,234.50")
    assert.doesNotMatch(describeNode(planned), /^(?:Time|Loops)/m)
  })

  test("every property of the server is in the details, and the query with the root", () => {
    const [root, scan] = fixture("hash-join")
    assert.ok(root !== undefined && scan !== undefined)
    for (const { name, value } of scan.node.details) {
      assert.ok(describeNode(scan).includes(`\n${name}: ${value}`), name)
    }
    assert.match(describeNode(root), /\n\nThe whole query\nPlanning Time: .*\nExecution Time: /)
    assert.doesNotMatch(describeNode(scan), /The whole query/)
  })
})
