import assert from "node:assert/strict"
import { describe, test } from "node:test"
import type { Row } from "../core/result.ts"
import { type LoadedWindow, WindowCache } from "./window-cache.ts"

/** A window whose rows hold their own index. */
function window(offset: number, limit: number, count = limit): LoadedWindow {
  const rows = Array.from({ length: count }, (_, index): Row => [String(offset + index)])
  return { offset, limit, rows }
}

const found = (rows: readonly Row[] | null) => rows?.map(([value]) => value).join(" ") ?? null

describe("a window cache", () => {
  test("finds rows that one window has", () => {
    const cache = new WindowCache()
    cache.add(window(10, 5))
    assert.equal(found(cache.find(10, 5)), "10 11 12 13 14")
    assert.equal(found(cache.find(12, 2)), "12 13")
    assert.equal(cache.find(9, 2), null)
    assert.equal(cache.find(14, 2), null)
  })

  test("knows that nothing follows a window that is not full", () => {
    const cache = new WindowCache()
    cache.add(window(10, 5, 3))
    assert.equal(found(cache.find(11, 100)), "11 12")
    assert.equal(found(cache.find(500, 10)), "")
    assert.equal(cache.find(0, 5), null)
  })

  test("drops the windows used the longest ago", () => {
    const cache = new WindowCache({ rows: 15, characters: 1000 })
    for (const offset of [0, 5, 10]) {
      cache.add(window(offset, 5))
    }
    assert.equal(cache.rows, 15)
    assert.notEqual(cache.find(0, 5), null)
    cache.add(window(15, 5))
    assert.equal(cache.rows, 15)
    assert.equal(cache.find(5, 5), null)
    assert.notEqual(cache.find(0, 5), null)
  })

  test("counts the text, and keeps a window that is too large alone", () => {
    const cache = new WindowCache({ rows: 100, characters: 10 })
    cache.add({ offset: 0, limit: 1, rows: [["1234", null]] })
    cache.add({ offset: 1, limit: 1, rows: [["12", "3456"]] })
    assert.deepEqual([cache.rows, cache.characters], [2, 10])
    cache.add({ offset: 2, limit: 1, rows: [["x".repeat(50)]] })
    assert.deepEqual([cache.rows, cache.characters], [1, 50])
  })

  test("does not keep twice the rows of a larger window", () => {
    const cache = new WindowCache()
    cache.add(window(0, 5))
    cache.add(window(5, 5))
    cache.add(window(0, 8))
    assert.equal(cache.rows, 13)
    cache.clear()
    assert.deepEqual([cache.rows, cache.characters], [0, 0])
  })
})
