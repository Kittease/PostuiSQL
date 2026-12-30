// Every kind of chart at three sizes, and the ticks of a time axis.
import { chartData } from "../../../src/ui/charts/index.ts"
import {
  fieldsOf,
  openChart,
  orderFields,
  orderRows,
  salesFields,
  salesRows,
} from "../../../src/ui/charts/testing.ts"

/** What it must print, whatever else it does. */
export const expected: readonly string[] = [
  "■ revenue  ■ cost  ■ balance",
  "▼ -47,080.13 (-5.1%) vs previous",
  "9,007,199,254,740,993.00",
  "+1,478 more",
  "Oct 2025",
]

export async function run(): Promise<void> {
  for (const [type, y] of [
    ["bar", ["revenue", "balance"]],
    ["stacked-bar", ["revenue", "cost", "balance"]],
    ["hbar-stacked", ["cost"]],
    ["line", ["revenue", "balance"]],
    ["area", ["revenue", "cost", "balance"]],
  ] as const) {
    const data = chartData(salesFields, salesRows, {
      type,
      x: "month",
      y,
      series: null,
      decimals: null,
    })
    for (const [columns, rows] of [
      [80, 24],
      [20, 5],
      [5, 2],
    ] as const) {
      console.log(openChart(type, data, columns, rows).screen)
    }
  }

  const tile = chartData(fieldsOf("revenue", "previous"), [["884120.125", "931200.25"]], {
    type: "value",
    x: null,
    y: ["revenue", "previous"],
    series: null,
    decimals: 2,
  })
  const exact = chartData(fieldsOf("bytes"), [["9007199254740992.995"]], {
    type: "value",
    x: null,
    y: ["bytes"],
    series: null,
    decimals: 2,
  })
  const block = { type: "table", x: null, y: [], series: null, decimals: 1 } as const
  const orders = chartData(orderFields, orderRows, block)
  for (const [columns, rows] of [
    [80, 24],
    [30, 5],
    [5, 2],
  ] as const) {
    console.log(openChart("value", tile, columns, rows).screen)
    console.log(openChart("value", exact, columns, rows).screen)
    console.log(openChart("table", orders, columns, rows).screen)
  }

  // A time axis, with each kind of tick, a gap and rows that are not in order.
  for (const dates of [
    ["2026-03-15 09:00:10+01", "2026-03-15 09:00:55+01", "2026-03-15 09:00:30.5+01"],
    ["2026-03-14 18:00:00", "2026-03-15 03:30:00", "2026-03-15 18:00:00"],
    ["2025-12-20", "2026-01-04", "2026-01-28"],
    ["2025-10-01", "2026-06-01", "2026-02-01"],
    ["0950-01-01", "2026-06-01", "1500-02-01"],
  ]) {
    const rows = dates.map((date, index) => [date, String(index * 7 - 3), index === 1 ? null : "5"])
    const spec = { type: "line", x: "day", y: ["a", "b"], series: null, decimals: null } as const
    const data = chartData(fieldsOf("day", "a", "b"), rows, spec)
    for (const [columns, rows] of [
      [80, 12],
      [20, 5],
    ] as const) {
      console.log(openChart("line", data, columns, rows).screen)
    }
  }
}
