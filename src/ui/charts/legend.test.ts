import assert from "node:assert/strict"
import { test } from "node:test"
import { widthOf } from "tui"
import { themes } from "../theme.ts"
import { type LegendEntry, legendLines, seriesColor } from "./legend.ts"

const entries = ["north", "south", "east", "west"].map(
  (text, index): LegendEntry => ({ color: seriesColor(themes.dark, index), text }),
)
const textOf = (columns: number, rows: number, from: readonly LegendEntry[] = entries) =>
  legendLines(from, columns, rows).map((line) => line.map(({ text }) => text).join(" "))

test("the colours of the theme are given in order, then again", () => {
  const { series } = themes.dark
  assert.equal(seriesColor(themes.dark, 0), series[0])
  assert.equal(seriesColor(themes.dark, series.length - 1), series.at(-1))
  assert.equal(seriesColor(themes.dark, series.length + 1), series[1])
})

test("a legend goes on several lines, then counts what is left out", () => {
  assert.deepEqual(textOf(40, 1), ["north south east west"])
  assert.deepEqual(textOf(18, 2), ["north south", "east west"])
  assert.deepEqual(textOf(27, 1), ["north south +2 more"])
  assert.deepEqual(textOf(3, 1), [])
  assert.deepEqual(textOf(40, 0), [])
})

test("a legend stays inside its columns", () => {
  const many = Array.from({ length: 5000 }, (_, index): LegendEntry => {
    return { color: 1, text: `a rather long name of a series ${index}` }
  })
  for (let columns = 1; columns < 90; columns += 4) {
    for (const line of legendLines(many, columns, 2)) {
      const width = line.reduce(
        (total, { color, text }) => total + widthOf(text) + (color === null ? 0 : 2),
        2 * (line.length - 1),
      )
      assert.ok(width <= columns, `${width} in ${columns}`)
    }
  }
})
