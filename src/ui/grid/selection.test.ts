import assert from "node:assert/strict"
import { describe, test } from "node:test"
import type { Row } from "../../core/index.ts"
import { Selection } from "./selection.ts"

describe("Selection", () => {
  const names = (selection: Selection) =>
    selection.places().map(({ index, row }) => `${index}:${row === null ? "?" : row.join()}`)

  test("a row without a complete key is known by its place", () => {
    const selection = new Selection([0, 1])
    const joined: Row = ["1", null]
    selection.add(3, joined)
    assert.equal(selection.has(3, joined), true)
    assert.equal(selection.has(4, joined), false)
    selection.add(5, ["1", "2"])
    assert.equal(selection.has(9, ["1", "2"]), true)
    selection.remove(8, ["1", "2"])
    assert.deepEqual(names(selection), ["3:1,"])
  })

  test("keys are told apart whatever they contain", () => {
    const selection = new Selection([0, 1])
    selection.add(0, ["a,b", "c"])
    assert.equal(selection.has(0, ["a", "b,c"]), false)
    assert.equal(new Selection([0]).has(1, ["#1"]), false)
    selection.add(1, undefined)
    assert.equal(selection.has(7, ["#1", "x"]), false)
  })

  test("a row selected by its place is known by its key once it was read", () => {
    const selection = new Selection([0])
    selection.add(1, undefined)
    selection.add(1, undefined)
    assert.deepEqual(names(selection), ["1:?"])
    selection.learn(0, [["a"], ["b"], ["c"]])
    assert.deepEqual(names(selection), ["1:b"])
    // A row was added before it.
    selection.learn(0, [["new"], ["a"], ["b"], ["c"]])
    assert.deepEqual(names(selection), ["2:b"])
    assert.deepEqual(
      [0, 1, 2, 3].map((index) => selection.has(index, undefined)),
      [false, false, true, false],
    )
    assert.equal(selection.countIn(0, 2), 0)
    assert.equal(selection.countIn(2, 3), 1)
  })

  test("a row that was read again has its new values", () => {
    const selection = new Selection([0])
    selection.add(0, ["a", "before"])
    selection.learn(0, [["a", "after"]])
    assert.deepEqual(names(selection), ["0:a,after"])
  })

  test("two selected rows can change places", () => {
    const selection = new Selection([0])
    selection.add(0, ["a"])
    selection.add(1, ["b"])
    selection.learn(0, [["b"], ["a"]])
    assert.deepEqual(names(selection).toSorted(), ["0:b", "1:a"])
    selection.remove(0, undefined)
    assert.deepEqual(names(selection), ["1:a"])
  })

  test("places after the last row are dropped, not the rows with a key", () => {
    const selection = new Selection([0])
    selection.add(8, undefined)
    selection.add(2, undefined)
    selection.add(9, ["a"])
    selection.trim(5)
    assert.deepEqual(names(selection), ["2:?", "9:a"])
    selection.trim(null)
    selection.add(7, undefined)
    selection.trim(5)
    assert.equal(selection.size, 2)
  })
})

test("a key that is known later keeps the rows that are selected", () => {
  const selection = new Selection([])
  selection.add(2, ["c", "x"])
  selection.add(7, undefined)
  selection.useKey([0])
  assert.equal(selection.size, 2)
  // Known by its key: it is found at another place, and what is there now is not selected.
  assert.equal(selection.has(3, ["c", "y"]), true)
  assert.equal(selection.has(2, ["b", "x"]), false)
  assert.equal(selection.has(7, undefined), true)
  selection.learn(7, [["h", "x"]])
  assert.equal(selection.has(8, ["h", "x"]), true)
})
