import assert from "node:assert/strict"
import { describe, test } from "node:test"
import type { ChartType, ReportBlock } from "../../core/index.ts"
import { blockBeside, lineOf, linesOf, visibleLines } from "./layout.ts"

function block(type: ChartType, row: number, width = 1): ReportBlock {
  return {
    title: "",
    source: { kind: "sql", sql: "select 1" },
    chart: { type, x: null, y: [], series: null, decimals: null },
    row,
    width,
  }
}

const sample = [block("value", 1), block("table", 1, 2), block("bar", 2), block("line", 2)]
const shape = (blocks: readonly ReportBlock[], columns: number) =>
  linesOf(blocks, columns).map((line) => line.map((one) => one.block))

describe("the lines", () => {
  test("follow the rows and the widths of the file when there is room", () => {
    assert.deepEqual(linesOf(sample, 90), [
      [
        { block: 0, x: 0, columns: 30 },
        { block: 1, x: 30, columns: 60 },
      ],
      [
        { block: 2, x: 0, columns: 45 },
        { block: 3, x: 45, columns: 45 },
      ],
    ])
  })

  test("have the blocks of a row side by side, wherever they are in the file", () => {
    assert.deepEqual(shape([block("bar", 7), block("bar", 2), block("bar", 7)], 100), [[1], [0, 2]])
  })

  test("continue below when a block would be too narrow", () => {
    assert.deepEqual(shape(sample, 48), [
      [0, 1],
      [2, 3],
    ])
    assert.deepEqual(shape(sample, 47), [[0, 1], [2], [3]])
    assert.deepEqual(shape(sample, 40), [[0], [1], [2], [3]])
    assert.deepEqual(
      shape(
        [1, 1, 1, 1].map((row) => block("value", row)),
        40,
      ),
      [
        [0, 1],
        [2, 3],
      ],
    )
  })

  test("have each block once and fill the width, at every width", () => {
    for (let columns = 1; columns <= 160; columns++) {
      const lines = linesOf(sample, columns)
      assert.deepEqual(
        lines.flat().map((one) => one.block),
        [0, 1, 2, 3],
      )
      for (const line of lines) {
        assert.equal(
          line.reduce((sum, one) => sum + one.columns, 0),
          columns,
        )
      }
    }
  })
})

describe("the lines in view", () => {
  const lines = linesOf(sample, 90)

  test("are all of them when they fit, and fill the height", () => {
    assert.deepEqual(visibleLines(sample, lines, 0, 0, 14), { first: 0, heights: [6, 8] })
    for (let rows = 14; rows <= 60; rows++) {
      const { first, heights } = visibleLines(sample, lines, 1, 0, rows)
      assert.equal(first, 0)
      assert.equal(
        heights.reduce((sum, height) => sum + height, 0),
        rows,
      )
    }
  })

  test("give a line of numbers no more than it can use", () => {
    const blocks = [block("value", 1), block("bar", 2)]
    assert.deepEqual(visibleLines(blocks, linesOf(blocks, 80), 0, 0, 40).heights, [7, 33])
  })

  test("have the one with the focus, and move as little as possible", () => {
    const blocks = [1, 2, 3, 4].map((row) => block("bar", row))
    const four = linesOf(blocks, 80)
    const firstFor = (focused: number, first: number) =>
      visibleLines(blocks, four, focused, first, 17).first
    assert.deepEqual(
      [0, 1, 2, 3].map((focused) => firstFor(focused, 0)),
      [0, 0, 1, 2],
    )
    assert.deepEqual(
      [3, 2, 1, 0].map((focused) => firstFor(focused, 2)),
      [2, 2, 1, 0],
    )
    assert.deepEqual(visibleLines(blocks, four, 3, 0, 17).heights, [8, 9])
  })

  test("leave no empty place at the end when the terminal grows", () => {
    const blocks = [1, 2, 3].map((row) => block("bar", row))
    assert.equal(visibleLines(blocks, linesOf(blocks, 80), 2, 2, 30).first, 0)
  })

  test("have at least one line, even without room for it", () => {
    assert.deepEqual(visibleLines(sample, lines, 1, 0, 3), { first: 1, heights: [3] })
  })
})

test("moving goes to the block that is the most on that side, and stops at the ends", () => {
  const lines = linesOf(sample, 90)
  const steps = (block: number) =>
    (["h", "j", "k", "l"] as const).map((direction) => blockBeside(lines, block, direction))
  assert.deepEqual(steps(0), [0, 2, 0, 1])
  assert.deepEqual(steps(1), [0, 3, 1, 1])
  assert.deepEqual(steps(2), [2, 2, 0, 3])
  assert.deepEqual(steps(3), [2, 3, 1, 3])
  assert.equal(lineOf(lines, 3), 1)
  assert.equal(blockBeside([], 0, "j"), 0)
})
