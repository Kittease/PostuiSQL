/** How a result is drawn. `value` is a single large number. */
export type ChartType = "bar" | "stacked-bar" | "hbar-stacked" | "line" | "area" | "value" | "table"

/** Maps the columns of a result to a chart. */
export interface ChartSpec {
  readonly type: ChartType
  /** The column with the categories, or null when the type needs none. */
  readonly x: string | null
  /** The columns with the numbers. */
  readonly y: readonly string[]
  /** The column whose values split the numbers into series. */
  readonly series: string | null
  /** How many decimals numbers are written with, from 0 to 9, or null for what they need. */
  readonly decimals: number | null
}
