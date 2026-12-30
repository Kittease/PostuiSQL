import assert from "node:assert/strict"
import { describe, test } from "node:test"
import type { ReportBlock } from "../../core/index.ts"
import { changeWidth, isAlone, maxWidth, moveAcross, moveAlong, type Place } from "./arrange.ts"

/** Blocks named by a letter, such as `A1 B1 C2`: the number is the row. */
function blocks(text: string, width = 1): ReportBlock[] {
  return text.split(" ").map((one) => ({
    title: one.slice(0, 1),
    source: { kind: "sql", sql: "select 1" },
    chart: { type: "table", x: null, y: [], series: null, decimals: null },
    row: Number(one.slice(1)),
    width,
  }))
}

/** Writes what a move gives in the same way, in the order of the file. */
function written(before: readonly ReportBlock[], places: readonly Place[] | null): string | null {
  return places?.map(({ from, row }) => `${before[from]?.title}${row}`).join(" ") ?? null
}

const along = (text: string, index: number, steps: number) =>
  written(blocks(text), moveAlong(blocks(text), index, steps))
const across = (text: string, index: number, steps: number) =>
  written(blocks(text), moveAcross(blocks(text), index, steps))

describe("along a row", () => {
  test("a block passes the others, up to the end", () => {
    assert.equal(along("A1 B1 C1 D2", 0, 1), "B1 A1 C1 D2")
    assert.equal(along("A1 B1 C1 D2", 0, 9), "B1 C1 A1 D2")
    assert.equal(along("A1 B1 C1 D2", 2, -2), "C1 A1 B1 D2")
    assert.equal(along("A1 B1 C1 D2", 2, 1), null)
    assert.equal(along("A1 B1 C1 D2", 0, -1), null)
    assert.equal(along("A1 B1 C1 D2", 3, 1), null)
  })

  test("the blocks of the other rows keep their place in the file", () => {
    assert.equal(along("A5 B2 C5", 0, 1), "C5 B2 A5")
  })
})

describe("between rows", () => {
  test("a block gets a row of its own, then goes to the next one, both ways", () => {
    const down = ["A1 B2 C3 D3", "A1 C2 D2 B2", "A1 C2 D2 B3"]
    let text = "A1 B1 C2 D2"
    for (const next of down) {
      text =
        across(
          text,
          text.split(" ").findIndex((one) => one.startsWith("B")),
          1,
        ) ?? ""
      assert.equal(text, next)
    }
    assert.equal(across(text, 3, 1), null)
    const up = ["A1 C2 D2 B2", "A1 B2 C3 D3", "A1 B1 C2 D2", "B1 A2 C3 D3"]
    for (const next of up) {
      text =
        across(
          text,
          text.split(" ").findIndex((one) => one.startsWith("B")),
          -1,
        ) ?? ""
      assert.equal(text, next)
    }
    assert.equal(across(text, 0, -1), null)
  })

  test("a count goes as far as it can", () => {
    assert.equal(across("A1 B1 C2 D2", 1, 2), "A1 C2 D2 B2")
    assert.equal(across("A1 B1 C2 D2", 1, 99), "A1 C2 D2 B3")
    assert.equal(across("A1 B1 C2 D2", 3, -99), "D1 A2 B2 C3")
  })

  test("the rows are numbered again, and the file follows them", () => {
    assert.equal(across("C30 A10 B10", 2, 1), "A1 B2 C3")
    assert.equal(across("A7", 0, 1), null)
  })
})

describe("the width", () => {
  const widths = (width: number, by: number) =>
    changeWidth(blocks("A1 B1", width), 0, by)?.map((place) => place.width) ?? null

  test("goes from 1 to the most, and only for that block", () => {
    assert.deepEqual(widths(2, 1), [3, 2])
    assert.deepEqual(widths(3, -9), [1, 3])
    assert.equal(widths(1, -1), null)
    assert.deepEqual(widths(2, 999), [maxWidth, 2])
    assert.equal(widths(maxWidth, 1), null)
  })

  test("one that the file makes wider can only get narrower", () => {
    assert.equal(widths(500, 1), null)
    assert.deepEqual(widths(500, -1), [499, 500])
  })

  test("only means something beside another block", () => {
    assert.equal(isAlone(blocks("A1 B1 C2"), 2), true)
    assert.equal(isAlone(blocks("A1 B1 C2"), 0), false)
  })
})
