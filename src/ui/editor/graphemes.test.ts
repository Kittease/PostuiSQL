import assert from "node:assert/strict"
import { test } from "node:test"
import { clusterCount, columnAt, indexAt } from "./graphemes.ts"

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
