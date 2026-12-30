import assert from "node:assert/strict"
import { test } from "node:test"
import { cellAt, clusterCount, clustersOf, columnAt, columnAtCell, indexAt } from "./graphemes.ts"

// One, two, one, five and four UTF-16 units.
const line = "ae\u0301漢👩‍💻🇫🇷"

test("clusterCount counts characters as people see them", () => {
  assert.equal(clusterCount(""), 0)
  assert.equal(clusterCount("select"), 6)
  assert.equal(clusterCount(line), 5)
})

test("indexAt finds where each character starts", () => {
  assert.deepEqual(
    [0, 1, 2, 3, 4, 5, 9].map((column) => indexAt(line, column)),
    [0, 1, 3, 4, 9, 13, 13],
  )
})

test("columnAt finds the character that contains an index", () => {
  assert.deepEqual(
    [0, 1, 2, 3, 4, 8, 9, 12, 13, 99].map((index) => columnAt(line, index)),
    [0, 1, 1, 2, 3, 3, 4, 4, 5, 5],
  )
})

test("cellAt counts the terminal cells before a character", () => {
  assert.deepEqual(
    [0, 1, 2, 3, 4, 5, 9].map((column) => cellAt(line, column)),
    [0, 1, 2, 4, 6, 8, 8],
  )
})

test("columnAtCell finds the character drawn over a cell", () => {
  assert.deepEqual(
    [0, 1, 2, 3, 4, 5, 6, 7, 8, Number.POSITIVE_INFINITY].map((cell) => columnAtCell(line, cell)),
    [0, 1, 2, 2, 3, 3, 4, 4, 5, 5],
  )
  assert.equal(columnAtCell("", 3), 0)
})

test("clustersOf splits a line into its characters", () => {
  assert.deepEqual(clustersOf(line), ["a", "e\u0301", "漢", "👩‍💻", "🇫🇷"])
  assert.deepEqual(clustersOf(""), [])
})
