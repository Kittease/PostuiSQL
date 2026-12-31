import type { ChartSpec, Field, Row, TypeRegistry } from "../../core/index.ts"
import type { ChartData } from "./data.ts"

/** The rows that the Chart tab draws. */
export interface ChartRows {
  /** The id of the result they come from. */
  readonly result: number
  /** Its statement. */
  readonly sql: string
  readonly fields: readonly Field[]
  /** The types of the database they were read from. */
  readonly types: TypeRegistry
  readonly rows: readonly Row[]
  /** Whether the result has more rows than those. */
  readonly more: boolean
}

/** What the SQL text says of its chart. */
export interface ChartHeader {
  /** The whole text that was read. */
  readonly text: string
  /** Null when no line gives a chart, or when that line is wrong. */
  readonly chart: ChartSpec | null
  /** What is wrong with the line, as a sentence for the user, or null. */
  readonly problem: string | null
}

/** What the Chart tab keeps, besides the chart itself, which is a line of the SQL text. */
export interface ChartState {
  loaded: ChartRows | null
  /** The id of the result whose rows are being read, or null. */
  loading: number | null
  /** The result whose rows could not be read, and why, as a sentence for the user. */
  failed: { readonly result: number; readonly message: string } | null
  /** The last text that was read, so that it is not read again for each frame. */
  header: ChartHeader | null
  /** The last chart that was drawn, for the same reason, with the result and the mapping it is of. */
  drawn: { readonly result: number; readonly spec: string; readonly data: ChartData } | null
}

/** Nothing was run. */
export function createChartState(): ChartState {
  return { loaded: null, loading: null, failed: null, header: null, drawn: null }
}
