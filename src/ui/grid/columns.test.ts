import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { columnGap, columnOf, fitColumns, headerWidth } from "./columns.ts"

/** Fits columns of these widths, and tells which ones were measured. */
function fit(widths: readonly number[], left: number, cursor: number, room: number) {
  const measured = new Set<number>()
  const placed = fitColumns({ left, cursor, count: widths.length, room }, (index) => {
    measured.add(index)
    return widths[index] ?? 0
  })
  return { placed, measured }
}

describe("fitColumns", () => {
  test("shows columns from the left, and cuts the last one", () => {
    assert.deepEqual(fit([5, 5, 5, 5], 0, 0, 16).placed, [
      { index: 0, x: 0, width: 5 },
      { index: 1, x: 7, width: 5 },
      { index: 2, x: 14, width: 2 },
    ])
  })

  test("scrolls no more than needed to have the cursor in view", () => {
    const first = (left: number, cursor: number) =>
      fit([5, 5, 5, 5, 5, 5], left, cursor, 13).placed[0]?.index
    assert.equal(first(0, 1), 0)
    assert.equal(first(0, 2), 1)
    assert.equal(first(1, 2), 1)
    assert.equal(first(3, 2), 2)
  })

  test("shows columns on the left again when there is room for them", () => {
    assert.deepEqual(
      fit([5, 5, 5, 5], 3, 3, 20).placed.map(({ index }) => index),
      [1, 2, 3],
    )
  })

  test("shows nothing without columns or without room", () => {
    assert.deepEqual(fit([], 0, 0, 20).placed, [])
    assert.deepEqual(fit([5], 0, 0, 0).placed, [])
    assert.deepEqual(fit([5], 0, 0, -3).placed, [])
  })

  test("for any widths, the cursor is whole, columns fit, and few others are measured", () => {
    const widths = Array.from({ length: 40 }, (_, index) => 1 + ((index * 17) % 28))
    for (const room of [1, 5, 27, 28, 29, 60, 122, 2000]) {
      for (let cursor = 0; cursor < widths.length; cursor++) {
        for (const left of [0, 5, cursor, 39]) {
          const { placed, measured } = fit(widths, left, cursor, room)
          const where = JSON.stringify({ room, cursor, left })
          const own = placed.find(({ index }) => index === cursor)
          assert.equal(own?.width, Math.min(widths[cursor] ?? 0, room), where)
          let x = 0
          for (const [position, column] of placed.entries()) {
            assert.equal(column.index, (placed[0]?.index ?? 0) + position, where)
            assert.equal(column.x, x, where)
            assert.ok(column.width > 0, where)
            x += column.width + columnGap
          }
          assert.ok(x - columnGap <= room, where)
          assert.ok(measured.size <= placed.length + 1, where)
        }
      }
    }
  })
})

test("the header has room for the markers", () => {
  const column = columnOf("漢字", "text", { primary: false, foreign: true })
  assert.equal(headerWidth(column), 4 + 3)
  assert.equal(headerWidth({ ...column, sort: "descending" }), 4 + 3 + 2)
})

test("numbers are on the right, and a primary key can point to another table", () => {
  const { align, key, reference } = columnOf("id", "number", { primary: true, foreign: true })
  assert.deepEqual([align, key, reference], ["right", "pk", true])
  for (const kind of ["text", "boolean", "timestamp", "array", "unknown"] as const) {
    assert.equal(columnOf("a", kind, { primary: false, foreign: false }).align, "left", kind)
  }
})
