// What the tests of the charts share: the types of PostgreSQL, and a chart drawn alone on a screen in
// memory.
import { createTestApp } from "tui"
import {
  type ChartSpec,
  type ChartType,
  defaultEngineId,
  type Field,
  findEngine,
  type Row,
} from "../../core/index.ts"
import { engines } from "../../engines/index.ts"
import { type Theme, themes } from "../theme.ts"
import * as data from "./data.ts"
import { drawChart } from "./index.ts"

const types = findEngine(engines, defaultEngineId).types([])

/** `chartData` for a result of PostgreSQL. */
export function chartData(
  fields: readonly Field[],
  rows: readonly Row[],
  spec: ChartSpec,
): data.ChartData {
  return data.chartData(fields, rows, spec, types)
}

/** A chart on a screen of its own size. */
export interface ChartTest {
  readonly theme: Theme
  readonly terminal: ReturnType<typeof createTestApp>
  /** The screen as text, one line per row. */
  readonly screen: string
}

/** Draws a chart that fills a screen of that size. */
export function openChart(
  type: ChartType,
  chart: data.ChartData,
  columns: number,
  rows: number,
  theme: Theme = themes.dark,
): ChartTest {
  const terminal = createTestApp({
    columns,
    rows,
    view: (frame) => drawChart({ frame, theme, rect: frame.rect }, type, chart),
  })
  return { theme, terminal, screen: terminal.screen().join("\n") }
}

/** Describes the columns of a result by their names only. */
export function fieldsOf(...names: readonly string[]): Field[] {
  return names.map((name): Field => {
    return { name, typeOid: 0, typeModifier: -1, tableOid: 0, columnNumber: 0 }
  })
}

/** One order for each row, with a column of each kind that a table block tells apart. */
export const orderFields: readonly Field[] = (
  [
    ["id", 23],
    ["customer", 25],
    ["postcode", 25],
    ["total", 1700],
    ["paid", 16],
    ["note", 25],
  ] as const
).map(([name, typeOid]): Field => {
  return { name, typeOid, typeModifier: -1, tableOid: 0, columnNumber: 0 }
})
export const orderRows: readonly Row[] = Array.from({ length: 1500 }, (_, index): Row => {
  const customer = ["Ada", "Grace Hopper", "漢字 漢字", "Zoé"][index % 4] ?? ""
  const total = index % 5 === 3 ? null : ((index * 7919) % 4000) - 450.255
  return [
    String(990 + index * 7),
    customer,
    `0${1000 + index}`,
    total === null ? null : total.toFixed(3),
    index % 2 === 0 ? "t" : "f",
    index % 3 === 0 ? null : `Leave it at the door,\nor call ${customer} first`,
  ]
})

/** Monthly sales, with a balance that is negative every third month. */
export const salesFields: readonly Field[] = fieldsOf("month", "revenue", "cost", "balance")
export const salesRows: readonly Row[] = [
  ["Jan", "41200", "16480", "-4120"],
  ["Feb", "38900", "15560", "3890"],
  ["Mar", "52310", "20924", "5231"],
  ["Apr", "47800", "19120", "-4780"],
  ["May", "60120", "24048", "6012"],
  ["Jun", "58400", "23360", "5840"],
  ["Jul", "63900", "25560", "-6390"],
  ["Aug", "61250", "24500", "6125"],
  ["Sep", "70480", "28192", "7048"],
  ["Oct", "74100", "29640", "-7410"],
  ["Nov", "71300", "28520", "7130"],
  ["Dec", "88412", "35365", "8841"],
]

/** The orders of a shop by status. */
export const statusFields: readonly Field[] = fieldsOf("status", "orders")
export const statusRows: readonly Row[] = [
  ["paid", "612"],
  ["shipped", "301"],
  ["pending", "120"],
  ["refunded", "41"],
  ["cancelled", "1"],
]
