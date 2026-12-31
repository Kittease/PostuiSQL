import assert from "node:assert/strict"
import { describe, test } from "node:test"
import type { ChartSpec, Row } from "../../core/index.ts"
import { foldSeries } from "./data.ts"
import { parseNumber } from "./numbers.ts"
import { chartData, fieldsOf } from "./testing.ts"

function spec(options: Partial<ChartSpec>): ChartSpec {
  return { type: "bar", x: null, y: [], series: null, decimals: null, ...options }
}

const fields = fieldsOf("day", "region", "sales", "cost")
const rows: readonly Row[] = [
  ["Mon", "north", "10", "4"],
  ["Mon", "south", "20.5", null],
  ["Tue", "north", null, "6"],
  ["Tue", "south", "7", "3"],
  ["Tue", "south", "1", "1"],
]

test("numbers are read as the server writes them", () => {
  const read = ["42", "-3.50", "1e3", ".5", "5.", "0"].map((text) => parseNumber(text))
  assert.deepEqual(read, [42, -3.5, 1000, 0.5, 5, 0])
  for (const value of [null, "", " ", "NaN", "Infinity", "-Infinity", "t", "0x10", "1e301"]) {
    assert.equal(parseNumber(value), null, String(value))
  }
})

describe("the rows of a result", () => {
  test("are the categories, with a series for each y column", () => {
    const data = chartData(fields, rows, spec({ x: "day", y: ["sales", "cost"] }))
    assert.deepEqual(data, {
      categories: ["Mon", "Mon", "Tue", "Tue", "Tue"],
      times: null,
      series: [
        { name: "sales", values: [10, 20.5, null, 7, 1] },
        { name: "cost", values: [4, null, 6, 3, 1] },
      ],
      tile: null,
      table: null,
      problem: null,
    })
  })

  test("are grouped by x when a column splits them into series", () => {
    const data = chartData(
      fields,
      rows,
      spec({ x: "day", y: ["sales"], series: "region", decimals: null }),
    )
    assert.deepEqual(data.categories, ["Mon", "Tue"])
    assert.deepEqual(data.series, [
      { name: "north", values: [10, null] },
      { name: "south", values: [20.5, 8] },
    ])
  })

  test("have times when all the categories are dates", () => {
    const dates: readonly Row[] = [
      ["2026-01-02", "north", "1", null],
      ["2026-01-01", "north", "2", null],
    ]
    const times = [Date.UTC(2026, 0, 2), Date.UTC(2026, 0, 1)]
    for (const series of [null, "region"]) {
      const data = chartData(fields, dates, spec({ x: "day", y: ["sales"], series }))
      assert.deepEqual(data.times, times)
    }
  })

  test("name the column too when several are split", () => {
    const data = chartData(
      fields,
      rows,
      spec({ x: "day", y: ["sales", "cost"], series: "region", decimals: null }),
    )
    assert.deepEqual(
      data.series.map(({ name }) => name),
      ["north sales", "north cost", "south sales", "south cost"],
    )
    assert.deepEqual(data.series[3]?.values, [null, 4])
  })

  test("are added up in one category without x", () => {
    const data = chartData(fields, rows, spec({ y: ["sales", "cost"] }))
    assert.deepEqual(data.categories, [""])
    assert.deepEqual(
      data.series.map(({ values }) => values),
      [[38.5], [14]],
    )
  })

  test("keep a category or a series that is NULL", () => {
    const data = chartData(
      fields,
      [[null, null, "1", null]],
      spec({ x: "day", y: ["sales"], series: "region", decimals: null }),
    )
    assert.deepEqual([data.categories, data.series[0]?.name], [["NULL"], "NULL"])
  })
})

test("what cannot be drawn is explained", () => {
  const problem = (given: readonly Row[], options: Partial<ChartSpec>) =>
    chartData(fields, given, spec(options)).problem ?? ""
  assert.match(problem(rows, { x: "month", y: ["sales"] }), /no column named month\./)
  assert.match(problem(rows, { x: "day", y: ["total"] }), /no column named total\./)
  assert.match(
    problem(rows, { x: "day", y: ["sales"], series: "shop", decimals: null }),
    /named shop\./,
  )
  assert.match(problem(rows, { x: "day" }), /no y column/)
  assert.match(problem([], { x: "day", y: ["sales"] }), /returned no rows/)
  assert.match(problem(rows, { x: "day", y: ["region"] }), /region does not hold numbers/)
  assert.match(problem([["Mon", null, null, null]], { x: "day", y: ["sales"] }), /no numbers/)
  assert.match(problem([["Mon", null, "NaN", null]], { x: "day", y: ["sales"] }), /no numbers/)
})

test("series beyond the limit are added up, the largest ones kept in their order", () => {
  const series = [3, 50, 1, 20].map((value, index) => ({
    name: `s${index}`,
    values: [value, index === 0 ? null : 1],
  }))
  assert.deepEqual(foldSeries(series, 4), series)
  assert.deepEqual(foldSeries(series, 2), [series[1], series[3], { name: "Other", values: [4, 1] }])
})
