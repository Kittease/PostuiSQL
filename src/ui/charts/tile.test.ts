import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { type Row, themeNames, type Value } from "../../core/index.ts"
import { themes } from "../theme.ts"
import { type ChartData, chartData } from "./data.ts"
import { largeDigits } from "./digits.ts"
import { fieldsOf, openChart } from "./testing.ts"

// Update the snapshots with: node --test --test-update-snapshots src/ui/charts/tile.test.ts
const asText = { serializers: [(value: string) => value] }

const fields = fieldsOf("revenue", "previous", "cost")

/** A tile on those rows, compared with `previous` when there is a second number. */
function tileOf(rows: readonly Row[], decimals: number | null = 2): ChartData {
  const y = (rows[0]?.length ?? 0) > 1 ? ["revenue", "previous"] : ["revenue"]
  return chartData(fields, rows, { type: "value", x: null, y, series: null, decimals })
}

/** The line that compares two numbers. */
function comparisonOf(value: Value, previous: Value, decimals: number | null = 0): string {
  const { screen } = openChart("value", tileOf([[value, previous]], decimals), 60, 3)
  return (screen.split("\n")[2] ?? "").trim()
}

describe("snapshots", () => {
  const tiles: readonly [string, ChartData][] = [
    ["a number that went down", tileOf([["884120.5", "931200.25"]])],
    ["a number alone", tileOf([["1234567"]], 0)],
  ]
  for (const [name, data] of tiles) {
    for (const [columns, rows] of [
      [20, 5],
      [54, 14],
      [120, 30],
    ] as const) {
      test(`${name} at ${columns}x${rows}`, (t) => {
        t.assert.snapshot(openChart("value", data, columns, rows).screen, asText)
      })
    }
  }
})

describe("the number", () => {
  const written = (rows: readonly Row[], decimals: number | null) =>
    openChart("value", tileOf(rows, decimals), 40, 1).screen.trim()

  test("has separators and the decimals of the mapping", () => {
    assert.equal(written([["1234567.891"]], 0), "1,234,568")
    assert.equal(written([["1234567.891"]], 1), "1,234,567.9")
    assert.equal(written([["1234567"]], 2), "1,234,567.00")
    assert.equal(written([["-1234.5"]], 2), "-1,234.50")
  })

  test("has the decimals of the server without a mapping, two at most", () => {
    assert.equal(written([["1234"]], null), "1,234")
    assert.equal(written([["1234.50"]], null), "1,234.50")
    assert.equal(written([["3.3333333333"]], null), "3.33")
  })

  test("keeps every digit of a bigint", () => {
    assert.equal(written([["9007199254740993"]], null), "9,007,199,254,740,993")
  })

  test("is the total of the rows", () => {
    assert.equal(written([["1000"], [null], ["500.5"]], null), "1,500.5")
  })

  test("is never cut", () => {
    const data = tileOf([["1234567", "1000000"]], 0)
    for (let columns = 1; columns <= 60; columns++) {
      for (let rows = 1; rows <= 4; rows++) {
        const { screen } = openChart("value", data, columns, rows)
        const expected = columns < 9 ? /^[t…]/ : /1,234,567/
        assert.match(screen, expected, `${columns}x${rows}`)
      }
    }
  })

  test("is in large digits only when they all fit", () => {
    const data = tileOf([["1234567"]], 0)
    const width = largeDigits("1,234,567")?.[0]?.length ?? 0
    assert.match(openChart("value", data, width, 4).screen, /█/)
    assert.doesNotMatch(openChart("value", data, width - 1, 4).screen, /█/)
    assert.doesNotMatch(openChart("value", data, width, 3).screen, /█/)
    assert.equal(largeDigits("1e+21"), null)
  })
})

describe("the comparison", () => {
  test("has a sign, a direction and a share of the other number", () => {
    assert.equal(comparisonOf("8000", "10000"), "▼ -2,000 (-20.0%) vs previous")
    assert.equal(comparisonOf("12000", "10000"), "▲ +2,000 (+20.0%) vs previous")
    assert.equal(comparisonOf("10000", "10000"), "= 0 (0.0%) vs previous")
    assert.equal(comparisonOf("-50", "-100"), "▲ +50 (+50.0%) vs previous")
  })

  test("uses the decimals of the mapping, and goes nowhere when they show no change", () => {
    assert.equal(comparisonOf("10.004", "10.25", 2), "▼ -0.25 (-2.4%) vs previous")
    assert.equal(comparisonOf("10.001", "10.002", 2), "= 0.00 (0.0%) vs previous")
  })

  test("has no share of zero, and says when there is nothing to compare with", () => {
    assert.equal(comparisonOf("5", "0"), "▲ +5 vs previous")
    assert.equal(comparisonOf("5", null), "no previous to compare with")
  })

  test("has the colour of its direction, in every theme", () => {
    for (const name of themeNames) {
      const theme = themes[name]
      for (const [value, mark, color] of [
        ["8", "▼ -2", theme.error],
        ["12", "▲ +2", theme.success],
        ["10", "= 0", theme.muted],
      ] as const) {
        const { terminal, screen } = openChart("value", tileOf([[value, "10"]], 0), 40, 3, theme)
        const at = terminal.find(mark)
        assert.ok(at, screen)
        for (let x = at.x; x < at.x + mark.length; x++) {
          if (terminal.cell(x, at.y).text.trim() !== "") {
            assert.equal(terminal.cell(x, at.y).fg, color, `${name}: ${mark}`)
          }
        }
      }
    }
  })

  test("gets shorter, then is left out, and keeps its sign", () => {
    const data = tileOf([["8000", "10000"]], 0)
    const last = (columns: number) =>
      openChart("value", data, columns, 3).screen.trimEnd().split("\n").at(-1)?.trim()
    assert.equal(last(29), "▼ -2,000 (-20.0%) vs previous")
    assert.equal(last(28), "▼ -2,000 (-20.0%)")
    assert.equal(last(16), "▼ -2,000")
    assert.equal(last(7), "-2,000")
    assert.equal(last(5), "8,000")
  })
})

test("a tile without a number, or with too many, says so", () => {
  const problem = (y: readonly string[], row: Row) =>
    chartData(fields, [row], { type: "value", x: null, y, series: null, decimals: null }).problem
  assert.match(problem(["revenue"], [null, "1", "1"]) ?? "", /revenue has no number/)
  assert.match(problem(["revenue", "previous"], [null, "1", "1"]) ?? "", /revenue has no number/)
  assert.match(problem(["revenue"], ["north", "1", "1"]) ?? "", /does not hold numbers/)
  assert.match(
    problem(["revenue", "previous", "cost"], ["1", "1", "1"]) ?? "",
    /takes one y column, or two/,
  )
})
