import assert from "node:assert/strict"
import { test } from "node:test"
import { firstPageRows, nextPageRows } from "./pages.ts"

const page = (rows: number, value: string | null) => Array.from({ length: rows }, () => [value])

test("pages of short rows grow step by step, up to 10,000 rows", () => {
  let size = firstPageRows
  const sizes: number[] = []
  while (sizes.length < 7) {
    size = nextPageRows(page(size, "abc"), size)
    sizes.push(size)
  }
  assert.deepEqual(sizes, [40, 160, 640, 2560, 10_000, 10_000, 10_000])
  assert.equal(nextPageRows(page(10, null), 10), 40)
})

test("pages of long rows shrink at once to about 1 MB, and never below a row", () => {
  assert.equal(nextPageRows(page(1000, "x".repeat(10_239)), 1000), 102)
  assert.equal(nextPageRows(page(10, "x".repeat(5_000_000)), 10), 1)
})
