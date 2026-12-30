import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { chartTypes } from "../../config/snippet-header.ts"
import type { ReportBlock, Snippet } from "../../core/index.ts"
import { blockOfValues, missingColumn, newBlock, valuesOfBlock } from "./block-form.ts"

const block: ReportBlock = {
  title: "Revenue",
  source: { kind: "sql", sql: "select 1\n  as n\n" },
  chart: { type: "bar", x: "month", y: ["a", "b, c"], series: "region", decimals: 0 },
  row: 3,
  width: 2,
}

describe("the values of the form", () => {
  test("make the same block when nothing changes", () => {
    assert.deepEqual(blockOfValues(valuesOfBlock(block), block), block)
    const plain: ReportBlock = {
      ...block,
      title: "",
      source: { kind: "snippet", name: "sales/revenue" },
      chart: { type: "table", x: null, y: [], series: null, decimals: null },
    }
    assert.deepEqual(blockOfValues(valuesOfBlock(plain), plain), plain)
  })

  test("write the columns as a chart line does", () => {
    assert.equal(valuesOfBlock(block).y, 'a, "b, c"')
    const typed = { ...valuesOfBlock(block), y: 'revenue,"cost of goods"' }
    assert.deepEqual(blockOfValues(typed, block).chart.y, ["revenue", "cost of goods"])
  })

  test("lose the spaces around them, except in SQL that is the same", () => {
    const values = { ...valuesOfBlock(block), sql: "\nselect 2\n", x: " day ", title: " T " }
    const { source, chart, title } = blockOfValues(values, block)
    assert.deepEqual([source, chart.x, title], [{ kind: "sql", sql: "select 2" }, "day", "T"])
  })

  test("a chart says which column it lacks", () => {
    const fieldOf = (type: ReportBlock["chart"]["type"], x: string | null, y: string[]) =>
      missingColumn({ ...block, chart: { type, x, y, series: null, decimals: null } })?.field
    assert.equal(fieldOf("bar", null, ["a"]), "x")
    assert.equal(fieldOf("bar", "m", []), "y")
    assert.equal(fieldOf("value", null, []), "y")
    assert.equal(fieldOf("table", null, []), undefined)
    for (const type of chartTypes) {
      assert.equal(fieldOf(type, "m", ["a"]), undefined)
    }
  })
})

test("a new block has the chart and the title of its snippet, or shows a table", () => {
  const snippet: Snippet = {
    scope: "repo",
    name: "a",
    text: "select 1",
    title: "A title",
    description: null,
    params: [],
    chart: block.chart,
  }
  const made = newBlock(snippet)
  assert.deepEqual([made.title, made.chart], ["A title", block.chart])
  assert.deepEqual(made.source, { kind: "snippet", name: "a" })
  const own = newBlock(null)
  assert.deepEqual([own.title, own.chart.type, own.source], ["", "table", { kind: "sql", sql: "" }])
})
