import assert from "node:assert/strict"
import { test } from "node:test"
import { frameBudget, isMet, memoryBudget, quantile, reportOf } from "../scripts/bench-report.ts"

test("a quantile is one of the values, whatever their order", () => {
  const values = [5, 1, 4, 2, 3]
  assert.deepEqual(
    [0, 0.5, 0.95, 1].map((share) => quantile(values, share)),
    [1, 3, 5, 5],
  )
  assert.deepEqual(values, [5, 1, 4, 2, 3])
})

test("the middle value decides, and not a slow frame among many", () => {
  assert.ok(isMet({ name: "a", budget: frameBudget, values: [1, 8, 90] }))
  assert.ok(!isMet({ name: "a", budget: frameBudget, values: [1, 8.1, 9] }))
})

test("nothing measured never meets a budget", () => {
  assert.ok(!isMet({ name: "a", budget: frameBudget, values: [] }))
  assert.ok(!isMet({ name: "a", budget: memoryBudget, values: [Number.NaN] }))
})

test("the report is a table that names what is missed", () => {
  const report = reportOf([
    { name: "Scroll", budget: frameBudget, values: [1, 2, 3] },
    { name: "Memory", budget: memoryBudget, values: [151] },
  ])
  assert.deepEqual(report.split("\n").slice(2), [
    "| Scroll | 1.0 ms | 2.0 ms | 3.0 ms | 3.0 ms | 8 ms | met |",
    "| Memory | 151.0 MB | 151.0 MB | 151.0 MB | 151.0 MB | 150 MB | MISSED |",
  ])
})
