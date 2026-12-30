import type { ChartSpec } from "./chart.ts"
import type { ScopedRef } from "./scope.ts"

/** What a block runs: the snippet of that name (`Snippet.name`), or its own SQL. */
export type BlockSource =
  | { readonly kind: "snippet"; readonly name: string }
  | { readonly kind: "sql"; readonly sql: string }

/** One tile of a report. */
export interface ReportBlock {
  /** Empty when the file gives none. */
  readonly title: string
  readonly source: BlockSource
  readonly chart: ChartSpec
  /** Blocks with the same row stand side by side, in the order of the file. From 1. */
  readonly row: number
  /** The share of the row it takes, relative to its neighbours. From 1. */
  readonly width: number
}

/** The value a report gives to a query parameter unless the user picks another. */
export interface ReportParam {
  readonly name: string
  readonly value: string
}

/** A dashboard. Its name is the one of its file, without `.toml`. */
export interface Report extends ScopedRef {
  /** Its name when the file gives none. */
  readonly title: string
  /** The time between two automatic refreshes, or null for none. */
  readonly refreshSeconds: number | null
  readonly params: readonly ReportParam[]
  readonly blocks: readonly ReportBlock[]
}
