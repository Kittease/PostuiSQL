import assert from "node:assert/strict"
import { describe, test } from "node:test"
import type { Color } from "tui"
import { type ChartType, type Row, themeNames } from "../../core/index.ts"
import { themes } from "../theme.ts"
import type { ChartData } from "./index.ts"
import {
  type ChartTest,
  chartData,
  fieldsOf,
  openChart,
  salesFields,
  salesRows,
} from "./testing.ts"

// Update the snapshots with: node --test --test-update-snapshots src/ui/charts/line.test.ts
const asText = { serializers: [(value: string) => value] }

const types = ["line", "area"] as const

function sales(type: ChartType, ...y: readonly string[]): ChartData {
  return chartData(salesFields, salesRows, { type, x: "month", y, series: null, decimals: null })
}

/** One series for each list of numbers, over categories named by a letter. */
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

const dayFields = fieldsOf("day", "north", "south", "west")

/** Rows for some days of 2026, the first one being 0. */
function days(...rows: readonly (readonly [number, ...(string | null)[]])[]): Row[] {
  return rows.map(([day, ...values]) => {
    const text = new Date(Date.UTC(2026, 0, 1 + day)).toISOString().slice(0, 10)
    return [text, ...values]
  })
}

function dated(type: ChartType, rows: readonly Row[], ...y: readonly string[]): ChartData {
  return chartData(dayFields, rows, { type, x: "day", y, series: null, decimals: null })
}

/** Ten weeks of orders in three regions, one of them closed for two weeks. */
const orders = days(
  ...Array.from({ length: 70 }, (_, day): [number, ...(string | null)[]] => {
    const wave = Math.sin(day / 8)
    const closed = day >= 28 && day < 42
    return [
      day,
      closed ? null : String(Math.round(420 + 160 * wave + 3 * day)),
      String(Math.round(300 - 90 * wave)),
      String(Math.round(60 + 2 * day)),
    ]
  }),
)

interface Dot {
  /** Two in each column and four in each row of the screen. */
  readonly x: number
  readonly y: number
  readonly color: Color
}

/** Every braille dot on the screen, from left to right, then from top to bottom. */
function dotsOf(chart: ChartTest): Dot[] {
  const { columns, rows } = chart.terminal.frame.rect
  const bits = [0x01, 0x08, 0x02, 0x10, 0x04, 0x20, 0x40, 0x80]
  const dots: Dot[] = []
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      const cell = chart.terminal.cell(column, row)
      const shape = (cell.text.codePointAt(0) ?? 0) - 0x2800
      if (shape > 0 && shape < 256) {
        for (const [at, bit] of bits.entries()) {
          if ((shape & bit) !== 0) {
            dots.push({ x: column * 2 + (at & 1), y: row * 4 + (at >> 1), color: cell.fg })
          }
        }
      }
    }
  }
  return dots.sort((a, b) => a.x - b.x || a.y - b.y)
}

/** The position of the zero line on the screen. */
function zeroOf(chart: ChartTest): { row: number; left: number } {
  const lines = chart.screen.split("\n")
  const row = lines.findIndex((line) => /[└┼┌]/.test(line))
  return { row, left: (lines[row] ?? "").search(/[└┼┌]/) + 1 }
}

function rowOfTick(chart: ChartTest, text: string): number {
  const row = chart.screen.split("\n").findIndex((line) => line.trimStart().startsWith(`${text} ┤`))
  assert.ok(row >= 0, chart.screen)
  return row
}

describe("snapshots", () => {
  for (const type of types) {
    const charts: readonly [string, ChartData][] = [
      ["one series", sales(type, "revenue")],
      ["three series", sales(type, "revenue", "cost", "balance")],
      ["one series by date", dated(type, orders, "north")],
      ["three series by date", dated(type, orders, "north", "south", "west")],
    ]
    for (const [name, data] of charts) {
      for (const [columns, rows] of [
        [20, 5],
        [54, 14],
        [120, 30],
      ] as const) {
        test(`${type} with ${name} at ${columns}x${rows}`, (t) => {
          t.assert.snapshot(openChart(type, data, columns, rows).screen, asText)
        })
      }
    }
  }
})

describe("points", () => {
  test("at the extremes are on the outer dots of the plot", () => {
    for (const [columns, rows] of [
      [40, 12],
      [80, 24],
      [160, 50],
    ] as const) {
      const chart = openChart("line", numbers([100, -100, 0, 100, -100]), columns, rows)
      const zero = zeroOf(chart)
      const dots = dotsOf(chart)
      const [first, last] = [dots[0], dots.at(-1)]
      // The first point is on the first column of dots after the axis, the last on the last one.
      assert.equal(first?.x, zero.left * 2)
      assert.equal(last?.x, columns * 2 - 1)
      // A tick is at the outer edge of its row: the top one above zero, the bottom one below.
      assert.equal(first?.y, rowOfTick(chart, "100") * 4)
      assert.equal(last?.y, rowOfTick(chart, "-100") * 4 + 3)
      assert.equal(Math.min(...dots.map(({ y }) => y)), first?.y)
      assert.equal(Math.max(...dots.map(({ y }) => y)), last?.y)
    }
  })

  test("are at the height of their value, within half a dot", () => {
    const values = [100, 93.7, 71, 50, 33.3, 25, 12.5, 4, 0]
    for (let rows = 6; rows <= 40; rows++) {
      const chart = openChart("line", numbers(values), 70, rows)
      const zero = zeroOf(chart)
      const lines = chart.screen.split("\n")
      const tickRow = lines.findIndex((line) => line.includes("┤"))
      const perRow = Number.parseFloat(lines[tickRow] ?? "") / (zero.row - tickRow)
      const dots = dotsOf(chart)
      const width = (70 - zero.left) * 2
      for (const [index, value] of values.entries()) {
        const x = zero.left * 2 + Math.round((index / (values.length - 1)) * (width - 1))
        const height = Math.round((value / perRow) * 4)
        const y = height === 0 ? zero.row * 4 + 1 : zero.row * 4 - height
        assert.ok(
          dots.some((dot) => dot.x === x && dot.y === y),
          `${value} in ${rows} rows`,
        )
      }
    }
  })

  test("zero is on its line, or at the lower edge when there is none", () => {
    const framed = openChart("line", numbers([0, 0]), 40, 10)
    assert.deepEqual([...new Set(dotsOf(framed).map(({ y }) => y))], [zeroOf(framed).row * 4 + 1])
    const bare = openChart("line", numbers([0, 6]), 40, 3)
    assert.equal(dotsOf(bare)[0]?.y, 3 * 4 - 1)
    assert.equal(dotsOf(bare).at(-1)?.y, 0)
  })

  test("a single one is in the middle", () => {
    for (const data of [numbers([5]), dated("line", days([3, "5"]), "north")]) {
      const chart = openChart("line", data, 40, 10)
      const { left } = zeroOf(chart)
      const columns = dotsOf(chart).map(({ x }) => x >> 1)
      const middle = left + Math.floor((40 - left) / 2)
      assert.deepEqual(columns, [middle, middle])
    }
  })

  test("more of them than columns are all drawn", () => {
    const many = Array.from({ length: 5000 }, (_, index) => (index === 4999 ? 900 : index % 7))
    const chart = openChart("line", numbers(many), 60, 12)
    assert.doesNotMatch(chart.screen, /shown/)
    assert.match(chart.screen, /c0 c481 .*c48…/)
    assert.equal(dotsOf(chart).at(-1)?.x, 119)
    assert.ok(dotsOf(chart).some(({ y }) => y < 12))
  })
})

describe("gaps", () => {
  /** The columns of the plot without a dot. */
  function emptyColumns(chart: ChartTest): number[] {
    const { left } = zeroOf(chart)
    const filled = new Set(dotsOf(chart).map(({ x }) => x))
    return Array.from({ length: chart.terminal.frame.rect.columns * 2 }, (_, x) => x).filter(
      (x) => x >= left * 2 && !filled.has(x),
    )
  }

  for (const type of types) {
    test(`a NULL breaks the ${type}`, () => {
      const whole = openChart(type, numbers([5, 5, 5, 5, 5]), 45, 10)
      const broken = openChart(type, numbers([5, 5, null, 5, 5]), 45, 10)
      const { left } = zeroOf(broken)
      const width = (45 - left) * 2
      const at = (index: number) => left * 2 + Math.round((index / 4) * (width - 1))
      assert.deepEqual(emptyColumns(whole), [])
      // Nothing is drawn between the points on each side.
      const between = Array.from({ length: at(3) - at(1) - 1 }, (_, index) => at(1) + 1 + index)
      assert.deepEqual(emptyColumns(broken), between)
    })
  }

  test("a point between two of them is a dash", () => {
    const chart = openChart("line", numbers([null, 5, null, 5, 5]), 45, 10)
    const { left } = zeroOf(chart)
    const [first, second, third] = dotsOf(chart)
    assert.ok(first && second && third)
    assert.equal(first.x % 2, 0)
    assert.deepEqual([second.x, second.y], [first.x + 1, first.y])
    assert.ok(first.x > left * 2 && third.x > second.x + 2)
  })

  test("a gap of one series leaves the others whole", () => {
    const chart = openChart("line", numbers([5, null, 5], [2, 2, 2]), 45, 10)
    const [, second] = themes.dark.series
    const columns = new Set(
      dotsOf(chart)
        .filter(({ color }) => color === second)
        .map(({ x }) => x),
    )
    assert.equal(columns.size, (45 - zeroOf(chart).left) * 2)
  })
})

describe("dates", () => {
  /** Where the line has its only peak, from 0 at the left edge to 1 at the right edge. */
  function peakOf(chart: ChartTest): number {
    const dots = dotsOf(chart)
    const top = Math.min(...dots.map(({ y }) => y))
    const peak = dots.filter(({ y }) => y === top)
    const left = zeroOf(chart).left * 2
    const middle = peak.reduce((sum, { x }) => sum + x, 0) / peak.length
    return (middle - left) / (chart.terminal.frame.rect.columns * 2 - 1 - left)
  }

  test("are as far apart as in time", () => {
    const rows = days([0, "0"], [10, "50"], [100, "0"])
    assert.ok(
      Math.abs(peakOf(openChart("line", dated("line", rows, "north"), 100, 20)) - 0.1) < 0.02,
    )
    const names = numbers([0, 50, 0])
    assert.ok(Math.abs(peakOf(openChart("line", names, 100, 20)) - 0.5) < 0.02)
  })

  test("are drawn in the order of time, whatever that of the rows", () => {
    for (const type of types) {
      const mixed = orders.map((_, index) => orders[(index * 29) % orders.length] ?? [])
      const screen = (rows: readonly Row[]) =>
        openChart(type, dated(type, rows, "north", "south"), 80, 20).screen
      assert.equal(screen(mixed), screen(orders))
      assert.equal(screen([...orders].reverse()), screen(orders))
    }
  })

  test("have labels under the chart", () => {
    const { screen } = openChart("line", dated("line", orders, "north"), 100, 20)
    assert.match(screen, /Jan 5 2026 +Jan 12 +Jan 19 +Jan 26 +Feb 2 +Feb 9 +Feb 16 +Feb 23 +Mar 2/)
  })

  test("with a NULL among them are categories like any other", () => {
    const rows: Row[] = [...days([0, "4"], [90, "5"]), [null, "6"]]
    const { screen } = openChart("line", dated("line", rows, "north"), 60, 12)
    assert.match(screen, /2026-01-01 +2026-04-01 +NULL/)
  })
})

describe("areas", () => {
  const [first, second] = themes.dark.series

  test("are filled from the line to zero, on both sides", () => {
    const chart = openChart("area", numbers([50, 50, -50, -50]), 60, 21)
    const { row, left } = zeroOf(chart)
    const dots = dotsOf(chart)
    const inColumn = (x: number) => dots.filter((dot) => dot.x === x).map(({ y }) => y)
    const above = inColumn(left * 2 + 4)
    assert.ok(above.length > 10 && above.every((y) => y < row * 4))
    assert.ok(row * 4 - Math.max(...above) <= 2, "it reaches zero")
    const below = inColumn(60 * 2 - 4)
    assert.ok(below.length > 10 && below.every((y) => y > row * 4 + 3))
    assert.ok(Math.min(...below) - (row * 4 + 3) <= 2, "it reaches zero")
    // The line itself is whole, and the fill has one dot in two.
    assert.equal(above[1], (above[0] ?? 0) + (((above[1] ?? 0) - (above[0] ?? 0)) % 2 || 2))
    assert.equal((above[4] ?? 0) - (above[3] ?? 0), 2)
  })

  test("keep the lowest series in front, whatever their order", () => {
    for (const data of [numbers([90, 90], [30, 30]), numbers([30, 30], [90, 90])]) {
      const chart = openChart("area", data, 60, 21)
      const { row, left } = zeroOf(chart)
      const [low, high] = data.series[0]?.values[0] === 30 ? [first, second] : [second, first]
      assert.equal(chart.terminal.cell(left + 5, row - 1).fg, low)
      const middle = rowOfHeight(chart, low) - 2
      assert.equal(chart.terminal.cell(left + 5, middle).fg, high)
    }
  })

  /** The highest row of a colour below the legend. */
  function rowOfHeight(chart: ChartTest, color: Color | undefined): number {
    const rows = dotsOf(chart).filter((dot) => dot.color === color)
    return Math.min(...rows.map(({ y }) => y >> 2))
  }

  test("a line does not fill anything", () => {
    const dots = dotsOf(openChart("line", numbers([50, 50]), 60, 21))
    assert.equal(new Set(dots.map(({ y }) => y)).size, 1)
  })
})

test("lines have the colours of their legend in every theme", () => {
  for (const name of themeNames) {
    const chart = openChart("line", sales("line", "revenue", "cost"), 60, 20, themes[name])
    for (const [index, series] of ["revenue", "cost"].entries()) {
      const at = chart.terminal.find(`■ ${series}`)
      const color = chart.terminal.cell(at?.x ?? 0, at?.y ?? 0).fg
      assert.equal(color, themes[name].series[index])
      assert.ok(dotsOf(chart).some((dot) => dot.color === color))
    }
  }
})

test("a small area has fewer labels, then no axis, then a note", () => {
  const data = sales("line", "revenue")
  const labels = (columns: number) =>
    (openChart("line", data, columns, 12).screen.match(/\b[A-Z][a-z]{2}\b/g) ?? []).length
  assert.equal(labels(80), 12)
  assert.ok(labels(36) > 1 && labels(36) < 12)
  assert.doesNotMatch(openChart("line", data, 14, 12).screen, /[┤└]/)
  assert.match(openChart("line", data, 3, 12).screen, /^to…/)
  for (const type of types) {
    for (let columns = 1; columns <= 50; columns += 3) {
      for (let rows = 1; rows <= 14; rows++) {
        const { screen } = openChart(type, sales(type, "revenue", "balance"), columns, rows)
        assert.match(screen, /[⠁-⣿]|^[t…]/, `${type} at ${columns}x${rows}`)
      }
    }
  }
})

test("without rows there is a sentence", () => {
  const { screen } = openChart("line", dated("line", [], "north"), 60, 10)
  assert.match(screen, /^The query returned no rows, so there is nothing to draw\.\n/)
})
