import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { type Color, createTestApp, widthOf } from "tui"
import { type ChartType, type Row, themeNames } from "../../core/index.ts"
import { themes } from "../theme.ts"
import { cellParts, type Part } from "./blocks.ts"
import { type ChartData, chartKinds, drawChart } from "./index.ts"
import { percentages } from "./shares.ts"
import {
  type ChartTest,
  chartData,
  openChart,
  salesFields,
  salesRows,
  statusFields,
  statusRows,
} from "./testing.ts"

// Update the snapshots with: node --test --test-update-snapshots src/ui/charts/charts.test.ts
const asText = { serializers: [(value: string) => value] }

function sales(type: ChartType, ...y: readonly string[]): ChartData {
  return chartData(salesFields, salesRows, { type, x: "month", y, series: null, decimals: null })
}

const orders = chartData(statusFields, statusRows, {
  type: "hbar-stacked",
  x: "status",
  y: ["orders"],
  series: null,
  decimals: null,
})

/** Bars of one series, or of several, named by a letter. */
function numbers(...series: readonly (readonly (number | null)[])[]): ChartData {
  return {
    categories: (series[0] ?? []).map((_, index) => `c${index}`),
    times: null,
    series: series.map((values, index) => ({ name: `s${index}`, values })),
    tile: null,
    table: null,
    problem: null,
  }
}

/** How many eighths of a cell have a colour, whether it is drawn as text or as background. */
function eighthsIn(chart: ChartTest, x: number, y: number, color: Color): number {
  const cell = chart.terminal.cell(x, y)
  const block = " ▁▂▃▄▅▆▇█".indexOf(cell.text || " ")
  if (block < 0) {
    return 0
  }
  const [front, back] = cell.inverse ? [cell.bg, cell.fg] : [cell.fg, cell.bg]
  return (front === color ? block : 0) + (back === color ? 8 - block : 0)
}

interface Bar {
  /** In eighths of a cell. */
  readonly up: number
  readonly down: number
}

/** The bars of a colour, from left to right, measured on the screen around the zero line. */
function barsOf(chart: ChartTest, color: Color, zeroRow: number): Bar[] {
  const { columns, rows } = chart.terminal.frame.rect
  const bars: Bar[] = []
  let inside = false
  for (let x = 0; x < columns; x++) {
    let [up, down] = [0, 0]
    for (let y = 0; y < rows; y++) {
      const eighths = eighthsIn(chart, x, y, color)
      up += y < zeroRow ? eighths : 0
      down += y > zeroRow ? eighths : 0
    }
    if (up + down > 0 && !inside) {
      bars.push({ up, down })
    }
    inside = up + down > 0
  }
  return bars
}

/** The row of the zero line, whose axis has a corner or a crossing. */
function zeroRowOf(chart: ChartTest): number {
  return chart.screen.split("\n").findIndex((line) => /[└┼┌]/.test(line))
}

describe("snapshots", () => {
  const charts: readonly [string, ChartType, ChartData][] = [
    ["bar", "bar", sales("bar", "revenue")],
    ["bar with groups and negative numbers", "bar", sales("bar", "revenue", "cost", "balance")],
    ["stacked bar", "stacked-bar", sales("stacked-bar", "revenue", "cost", "balance")],
    ["horizontal stacked bar", "hbar-stacked", orders],
  ]
  for (const [name, type, data] of charts) {
    for (const [columns, rows] of [
      [20, 5],
      [54, 14],
      [120, 30],
    ] as const) {
      test(`${name} at ${columns}x${rows}`, (t) => {
        t.assert.snapshot(openChart(type, data, columns, rows).screen, asText)
      })
    }
  }
})

describe("bars", () => {
  const color = themes.dark.series[0] ?? "default"

  test("are as high as their value, within an eighth of a cell", () => {
    const values = [100, 93.7, 71, 50, 33.3, 25, 12.5, 4, 1, 0.2]
    for (let rows = 4; rows <= 40; rows++) {
      const chart = openChart("bar", numbers(values), 60, rows)
      const bars = barsOf(chart, color, zeroRowOf(chart))
      assert.equal(bars.length, values.length, chart.screen)
      const perRow = scaleOf(chart)
      for (const [index, bar] of bars.entries()) {
        const exact = ((values[index] ?? 0) / perRow) * 8
        assert.ok(Math.abs(bar.up - exact) <= 1, `${bar.up} for ${exact} in ${rows} rows`)
        assert.equal(bar.down, 0)
      }
    }
  })

  test("go below the zero line when negative, as far as the positive ones go above", () => {
    for (const theme of themeNames) {
      const chart = openChart("bar", numbers([40, -40, 13, -13, 0]), 60, 24, themes[theme])
      const bars = barsOf(chart, themes[theme].series[0] ?? "default", zeroRowOf(chart))
      assert.deepEqual(
        bars.map(({ up, down }) => [up > 0, down > 0]),
        [
          [true, false],
          [false, true],
          [true, false],
          [false, true],
        ],
      )
      assert.equal(bars[0]?.up, bars[1]?.down)
      assert.equal(bars[2]?.up, bars[3]?.down)
      assert.match(chart.screen, /-40 ┤/)
    }
  })

  test("hang from the zero line when all are negative", () => {
    const chart = openChart("bar", numbers([-5, -10]), 40, 12)
    assert.equal(zeroRowOf(chart), 0)
    const [small, large] = barsOf(chart, color, 0)
    assert.ok(small && large && Math.abs(small.down * 2 - large.down) <= 1)
  })

  test("a tick is at the height of its value", () => {
    const chart = openChart("bar", numbers([20, 40, 60]), 40, 16)
    const zeroRow = zeroRowOf(chart)
    for (const [index, bar] of barsOf(chart, color, zeroRow).entries()) {
      const value = [20, 40, 60][index] ?? 0
      const row = chart.terminal.find(`${value} ┤`)?.y
      if (row !== undefined) {
        assert.equal(bar.up, (zeroRow - row) * 8, `${value}`)
      }
    }
    assert.ok(chart.terminal.find("20 ┤") || chart.terminal.find("40 ┤"), chart.screen)
  })

  test("a NULL leaves an empty place", () => {
    const chart = openChart("bar", numbers([4, null, 4]), 40, 10)
    assert.equal(barsOf(chart, color, zeroRowOf(chart)).length, 2)
    assert.match(chart.screen, /c0 +c1 +c2/)
  })

  test("of a group have the colour of their series, and a legend", () => {
    const chart = openChart("bar", numbers([4, 8], [2, 2]), 40, 12)
    for (const [index, name] of ["s0", "s1"].entries()) {
      const at = chart.terminal.find(`■ ${name}`)
      assert.ok(at)
      const expected = themes.dark.series[index] ?? "default"
      assert.equal(chart.terminal.cell(at.x, at.y).fg, expected)
      assert.equal(barsOf(chart, expected, zeroRowOf(chart)).length, 2)
    }
  })

  test("a single series has no legend", () => {
    assert.doesNotMatch(openChart("bar", numbers([4, 8]), 40, 12).screen, /■/)
  })
})

/** What a row is worth, from the highest tick of the axis. */
function scaleOf(chart: ChartTest): number {
  const lines = chart.screen.split("\n")
  const row = lines.findIndex((line) => line.includes("┤"))
  return Number.parseFloat(lines[row] ?? "") / (zeroRowOf(chart) - row)
}

describe("stacked bars", () => {
  test("have the height of their total, and each part the height of its value", () => {
    const series = [
      [50, 10, 3],
      [30, 40, 3],
      [20, 25, 3],
    ]
    const chart = openChart("stacked-bar", numbers(...series), 60, 30)
    const zeroRow = zeroRowOf(chart)
    const perRow = scaleOf(chart)
    const heights = series.map((_, index) =>
      barsOf(chart, themes.dark.series[index] ?? "default", zeroRow).map(({ up }) => up),
    )
    for (const [category, total] of [100, 75, 9].entries()) {
      const height = heights.reduce((sum, bars) => sum + (bars[category] ?? 0), 0)
      assert.ok(Math.abs(height - (total / perRow) * 8) <= 1)
    }
    for (const [index, values] of series.entries()) {
      for (const category of [0, 1]) {
        const exact = ((values[category] ?? 0) / perRow) * 8
        assert.ok(Math.abs((heights[index]?.[category] ?? 0) - exact) <= 1)
      }
    }
  })

  test("put negative numbers below the zero line", () => {
    const chart = openChart("stacked-bar", numbers([10, 10], [-5, 5], [-5, -10]), 40, 24)
    const zeroRow = zeroRowOf(chart)
    const [first, second, third] = themes.dark.series.map((color) => barsOf(chart, color, zeroRow))
    assert.deepEqual(
      [first?.map(({ down }) => down), second?.map(({ up }) => up > 0)],
      [
        [0, 0],
        [false, true],
      ],
    )
    assert.equal(third?.[1]?.down, first?.[0]?.up)
    assert.equal((second?.[0]?.down ?? 0) + (third?.[0]?.down ?? 0), first?.[0]?.up)
  })

  test("add up the series that have no colour left", () => {
    const series = Array.from({ length: 9 }, (_, index) => [100 - index * 10])
    const { screen } = openChart("stacked-bar", numbers(...series), 80, 20)
    assert.match(screen, /■ s0 {2}■ s1 {2}■ s2 {2}■ s3 {2}■ s4 {2}■ s5 {2}■ Other/)
    assert.doesNotMatch(screen, /s6/)
  })
})

test("a cell keeps the end of the bar and its two largest parts", () => {
  const parts = (...lengths: readonly number[]) =>
    lengths.map((eighths, color): Part => ({ color, eighths }))
  assert.deepEqual(cellParts(parts(12, 4), 1), parts(4, 4))
  assert.deepEqual(cellParts(parts(1, 4, 1), 0), [
    { color: 1, eighths: 6 },
    { color: null, eighths: 2 },
  ])
  assert.deepEqual(cellParts(parts(4, 1, 3), 0), [
    { color: 0, eighths: 5 },
    { color: 2, eighths: 3 },
  ])
  assert.deepEqual(cellParts(parts(3), 1), [{ color: null, eighths: 8 }])
})

describe("shares", () => {
  /** The eighths of a cell that each colour takes in the first row. */
  function lengthsOf(chart: ChartTest): Map<Color, number> {
    const lengths = new Map<Color, number>()
    for (let x = 0; x < chart.terminal.frame.rect.columns; x++) {
      const cell = chart.terminal.cell(x, 0)
      const block = " ▏▎▍▌▋▊▉█".indexOf(cell.text)
      assert.ok(block > 0, `cell ${x} is "${cell.text}"`)
      for (const [color, eighths] of [
        [cell.fg, block],
        [cell.bg, 8 - block],
      ] as const) {
        lengths.set(color, (lengths.get(color) ?? 0) + eighths)
      }
    }
    return lengths
  }

  test("fill the whole width, each in proportion", () => {
    const values = [612, 301, 120, 41]
    const total = 1074
    const data = numbers(...values.map((value) => [value]))
    for (let columns = 12; columns <= 160; columns++) {
      const lengths = lengthsOf(openChart("hbar-stacked", data, columns, 8))
      assert.equal(lengths.get(themes.dark.background) ?? 0, 0, `${columns} columns`)
      assert.equal(
        [...lengths.values()].reduce((sum, length) => sum + length, 0),
        columns * 8,
      )
      for (const [index, value] of values.entries()) {
        const length = lengths.get(themes.dark.series[index] ?? "default") ?? 0
        const exact = (value / total) * columns * 8
        assert.ok(Math.abs(length - exact) <= 1.5, `${length} for ${exact}`)
      }
    }
  })

  test("have percentages that add up to 100", () => {
    assert.deepEqual(percentages([1, 1, 1]), ["33.4%", "33.3%", "33.3%"])
    assert.deepEqual(percentages([99999, 1, 0]), ["100.0%", "<0.1%", "0.0%"])
    assert.deepEqual(percentages([7]), ["100.0%"])
  })

  test("come from the categories, or from the series when there are several", () => {
    const list = (data: ChartData) => openChart("hbar-stacked", data, 40, 12).screen
    assert.match(list(orders), /■ paid +56\.9% +612\n■ shipped +28\.0% +301\n/)
    assert.match(list(numbers([1, 2], [3, 2])), /■ s0 +37\.5% +3\n■ s1 +62\.5% +5/)
  })

  test("add up the smallest parts when there are more than colours", () => {
    const { screen } = openChart("hbar-stacked", numbers([9, 1, 8, 7, 2, 6, 5, 4]), 40, 12)
    assert.match(screen, /■ c6 .*\n■ c7 .*\n■ Other +7\.1% +3$/m)
    assert.doesNotMatch(screen, /c1|c4/)
  })

  test("are refused for a negative number and for a total of zero", () => {
    const { screen } = openChart("hbar-stacked", numbers([4, -1]), 80, 4)
    assert.match(screen, /c1 is negative, so it has no share/)
    assert.match(openChart("hbar-stacked", numbers([0, 0]), 80, 4).screen, /The total is zero/)
  })
})

describe("little data", () => {
  const types = ["bar", "stacked-bar", "hbar-stacked"] as const
  const spec = (type: ChartType) => ({
    type,
    x: "status",
    y: ["orders"],
    series: null,
    decimals: null,
  })

  for (const type of types) {
    test(`${type} says that there is nothing to draw`, () => {
      const data = chartData(statusFields, [], spec(type))
      const { screen } = openChart(type, data, 60, 10)
      assert.match(screen, /^The query returned no rows, so there is nothing to draw\.\n/)
    })

    test(`${type} draws a single value`, (t) => {
      const data = chartData(statusFields, statusRows.slice(0, 1), spec(type))
      t.assert.snapshot(openChart(type, data, 40, 10).screen, asText)
    })
  }

  test("zeros have an axis and no bar", () => {
    const chart = openChart("bar", numbers([0, 0]), 40, 10)
    assert.match(chart.screen, /0 └/)
    assert.deepEqual(barsOf(chart, themes.dark.series[0] ?? "default", zeroRowOf(chart)), [])
  })
})

describe("a small area", () => {
  const data = sales("bar", "revenue")

  test("has fewer labels, then no axis, then a note", () => {
    const labels = (screen: string) => (screen.match(/\b[A-Z][a-z]{2}\b/g) ?? []).length
    const [wide, narrow] = [openChart("bar", data, 80, 12), openChart("bar", data, 36, 12)]
    assert.equal(labels(wide.screen), 12)
    assert.ok(labels(narrow.screen) > 1 && labels(narrow.screen) < 12, narrow.screen)
    assert.match(narrow.screen, /┤/)
    const bare = openChart("bar", data, 14, 12).screen
    assert.doesNotMatch(bare, /[┤└]/)
    assert.match(bare, /█/)
    assert.doesNotMatch(openChart("bar", data, 40, 3).screen, /[┤└]|Jan/)
    assert.equal(openChart("bar", data, 10, 3).screen.trimEnd(), "too small")
    assert.equal(openChart("hbar-stacked", orders, 9, 5).screen.trimEnd(), "too small")
  })

  test("says how many categories it shows, and is scaled on them", () => {
    const many = numbers(Array.from({ length: 1500 }, (_, index) => index))
    const chart = openChart("bar", many, 60, 12)
    assert.match(chart.screen, /^5\d of 1,500 shown\n/)
    assert.match(chart.screen, /50 ┤/)
    assert.match(openChart("bar", many, 60, 2).screen, /^60 of 1,500 shown\n/)
  })

  test("never breaks a chart, at any size", () => {
    const charts: readonly [ChartType, ChartData][] = [
      ["bar", data],
      ["bar", sales("bar", "revenue", "cost", "balance")],
      ["stacked-bar", sales("stacked-bar", "revenue", "cost", "balance")],
      ["hbar-stacked", orders],
    ]
    for (const [type, one] of charts) {
      for (let columns = 1; columns <= 50; columns += 3) {
        for (let rows = 1; rows <= 14; rows++) {
          const { screen } = openChart(type, one, columns, rows)
          assert.match(screen, /[▁-▏]|^[t…]/, `${type} at ${columns}x${rows}`)
        }
      }
    }
  })
})

test("charts are the same in every theme, with its colours", () => {
  const data = sales("stacked-bar", "revenue", "cost", "balance")
  const { screen } = openChart("stacked-bar", data, 60, 20)
  for (const name of themeNames) {
    const theme = themes[name]
    const chart = openChart("stacked-bar", data, 60, 20, theme)
    assert.equal(chart.screen, screen)
    const zeroRow = zeroRowOf(chart)
    for (const color of theme.series.slice(0, 2)) {
      assert.equal(barsOf(chart, color, zeroRow).length, 12, `${name}: ${color}`)
    }
  }
})

test("a chart stays inside its area", () => {
  const rows: Row[] = [
    ["a long name\nof a category", "-5"],
    ["漢字漢字漢字漢字", "7"],
  ]
  const theme = themes.dark
  for (const { type } of chartKinds) {
    for (let columns = 1; columns <= 30; columns++) {
      const rect = { x: 3, y: 2, columns, rows: 1 + (columns % 9) }
      const given = type === "hbar-stacked" ? statusRows : rows
      const spec = { type, x: "status", y: ["orders"], series: null, decimals: null }
      const terminal = createTestApp({
        columns: 40,
        rows: 14,
        view: (frame) =>
          drawChart({ frame, theme, rect }, type, chartData(statusFields, given, spec)),
      })
      for (const [y, line] of terminal.screen().entries()) {
        const inside = y >= rect.y && y < rect.y + rect.rows
        assert.equal(line.slice(0, rect.x).trim(), "")
        assert.ok(widthOf(line) <= (inside ? rect.x + columns : 0), `${type}: ${line}`)
      }
    }
  }
})

test("every type has a drawing", () => {
  const types = ["bar", "stacked-bar", "hbar-stacked", "line", "area", "value", "table"] as const
  for (const type of types) {
    const { screen } = openChart(type, sales(type, "revenue"), 80, 10)
    assert.doesNotMatch(screen, /cannot be drawn/)
    assert.notEqual(screen.trim(), "")
  }
  assert.deepEqual(
    chartKinds.map(({ type }) => type),
    types,
  )
})
