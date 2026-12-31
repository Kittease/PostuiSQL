// Turns the rows of a result into what a chart draws: categories, and series of numbers.
import type { ChartSpec, Field, Row, TypeRegistry } from "../../core/index.ts"
import { timesOf } from "./dates.ts"
import { isNumeric, parseNumber } from "./numbers.ts"
import { type TableData, tableData } from "./table-data.ts"
import { type TileData, tileData } from "./tile-data.ts"

/** The numbers of one colour of a chart. */
export interface Series {
  readonly name: string
  /** One for each category; null where there is no number to draw. */
  readonly values: readonly (number | null)[]
}

/** What a chart draws. Build it once for a result: drawing happens on every frame. */
export interface ChartData {
  /** The labels of the `x` column, or a single empty one when the chart has no such column. */
  readonly categories: readonly string[]
  /** The time of each category, in milliseconds, or null unless all of them are dates. */
  readonly times: readonly number[] | null
  readonly series: readonly Series[]
  /** What a `value` tile shows, or null for the other types. */
  readonly tile: TileData | null
  /** What a `table` block shows, or null for the other types. */
  readonly table: TableData | null
  /** Why there is nothing to draw, as a sentence for the user, or null. */
  readonly problem: string | null
}

function nothing(problem: string): ChartData {
  return { categories: [], times: null, series: [], tile: null, table: null, problem }
}

/** Adds a number to those already in a cell of a series. A NULL changes nothing. */
function add(values: (number | null)[], index: number, value: number | null): void {
  if (value !== null) {
    values[index] = (values[index] ?? 0) + value
  }
}

function emptyValues(count: number): (number | null)[] {
  return Array.from({ length: count }, (): number | null => null)
}

/** One category for each row, and one series for each `y` column. */
function seriesOfColumns(
  rows: readonly Row[],
  x: number | null,
  y: readonly number[],
  names: readonly string[],
): ChartData {
  // Without categories, everything is added up in a single one.
  const categories = x === null ? [""] : rows.map((row) => row[x] ?? "NULL")
  const series = y.map((column, at): Series => {
    const values = emptyValues(categories.length)
    for (const [index, row] of rows.entries()) {
      add(values, x === null ? 0 : index, parseNumber(row[column] ?? null))
    }
    return { name: names[at] ?? "", values }
  })
  const times = timesOf(categories)
  return { categories, times, series, tile: null, table: null, problem: null }
}

/** Gives each text a position, in the order they first appear. */
function positions(texts: readonly string[]): Map<string, number> {
  const found = new Map<string, number>()
  for (const text of texts) {
    if (!found.has(text)) {
      found.set(text, found.size)
    }
  }
  return found
}

/** One series for each value of the `series` column. The rows of a category are put together. */
function seriesOfValues(
  rows: readonly Row[],
  x: number | null,
  y: readonly number[],
  names: readonly string[],
  split: number,
): ChartData {
  const categoryOf = (row: Row) => (x === null ? "" : (row[x] ?? "NULL"))
  const seriesOf = (row: Row) => row[split] ?? "NULL"
  const categories = positions(rows.map(categoryOf))
  const groups = positions(rows.map(seriesOf))
  const values = Array.from({ length: groups.size * y.length }, () => emptyValues(categories.size))
  for (const row of rows) {
    const group = groups.get(seriesOf(row)) ?? 0
    const category = categories.get(categoryOf(row)) ?? 0
    for (const [at, column] of y.entries()) {
      add(values[group * y.length + at] ?? [], category, parseNumber(row[column] ?? null))
    }
  }
  const series = [...groups.keys()].flatMap((group, index) =>
    names.map(
      (name, at): Series => ({
        name: names.length === 1 ? group : `${group} ${name}`,
        values: values[index * y.length + at] ?? [],
      }),
    ),
  )
  const labels = [...categories.keys()]
  const times = timesOf(labels)
  return { categories: labels, times, series, tile: null, table: null, problem: null }
}

/**
 * Reads the columns that a chart needs.
 *
 * Each row is a category, and each `y` column a series. With a `series` column, its values are the
 * series instead, and rows with the same `x` make one category. Numbers that fall in the same
 * place are added.
 *
 * A `value` tile adds up all the rows, and a `table` block shows them as they are.
 *
 * @param types those of the database that the rows come from.
 */
export function chartData(
  fields: readonly Field[],
  rows: readonly Row[],
  spec: ChartSpec,
  types: TypeRegistry,
): ChartData {
  const wanted = [...spec.y]
  for (const name of [spec.x, spec.series]) {
    if (name !== null) {
      wanted.push(name)
    }
  }
  const missing = wanted.find((name) => !fields.some((field) => field.name === name))
  if (missing !== undefined) {
    return nothing(`The result has no column named ${missing}. Change the columns of the chart.`)
  }
  if (spec.y.length === 0 && spec.type !== "table") {
    return nothing("The chart has no y column. Choose a column with numbers.")
  }
  if (rows.length === 0) {
    return nothing("The query returned no rows, so there is nothing to draw.")
  }
  const indexOf = (name: string) => fields.findIndex((field) => field.name === name)
  if (spec.type === "table") {
    const table = tableData(fields, rows, spec, types)
    return { categories: [], times: null, series: [], tile: null, table, problem: null }
  }
  const y = spec.y.map(indexOf)
  for (const [at, column] of y.entries()) {
    const filled = rows.filter((row) => (row[column] ?? null) !== null)
    if (filled.length > 0 && !filled.some((row) => isNumeric(row[column] ?? null))) {
      return nothing(`The column ${spec.y[at] ?? ""} does not hold numbers. Choose another one.`)
    }
  }
  if (spec.type === "value") {
    const tile = tileData(rows, y, spec)
    return typeof tile === "string"
      ? nothing(tile)
      : { categories: [], times: null, series: [], tile, table: null, problem: null }
  }
  const x = spec.x === null ? null : indexOf(spec.x)
  const data =
    spec.series === null
      ? seriesOfColumns(rows, x, y, spec.y)
      : seriesOfValues(rows, x, y, spec.y, indexOf(spec.series))
  const empty = data.series.every(({ values }) => values.every((value) => value === null))
  return empty ? nothing("The query returned no numbers, so there is nothing to draw.") : data
}

/** How the series that are too many to have their own colour are called together. */
export const otherName = "Other"

/** The numbers of a series added up, gaps left out. */
export function totalOf(series: Series): number {
  return series.values.reduce((total: number, value) => total + (value ?? 0), 0)
}

/**
 * Keeps the `limit` series with the largest totals, in their order, and adds the others up in a
 * last one. Only for charts whose series are parts of a whole.
 */
export function foldSeries(series: readonly Series[], limit: number): readonly Series[] {
  if (series.length <= limit) {
    return series
  }
  const kept = new Set(
    series
      .map((one, index) => ({ index, size: Math.abs(totalOf(one)) }))
      .sort((a, b) => b.size - a.size || a.index - b.index)
      .slice(0, limit)
      .map(({ index }) => index),
  )
  const values = emptyValues(series[0]?.values.length ?? 0)
  for (const [index, one] of series.entries()) {
    if (!kept.has(index)) {
      for (const [at, value] of one.values.entries()) {
        add(values, at, value)
      }
    }
  }
  return [...series.filter((_, index) => kept.has(index)), { name: otherName, values }]
}
