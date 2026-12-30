import type { ReportBlock } from "../../core/index.ts"
import type { ChartData } from "../charts/data.ts"

/** What a block is about to do. `idle` when nothing is asked of it. */
export type BlockActivity = "idle" | "waiting" | "running"

/** A block of the report that is open, and what its query gave. */
export interface BlockState {
  readonly block: ReportBlock
  /** What it is called: its title, or else its snippet or its number. */
  readonly title: string
  /** The query as it is written, or null when its snippet cannot be used. */
  readonly sql: string | null
  activity: BlockActivity
  /** What the last query that worked gave, or null. */
  chart: ChartData | null
  /** Why the last query failed, as a sentence, or null. */
  error: string | null
  /** Whether the result has more rows than those that were read. */
  cut: boolean
}

/** The report that is open in place of the SQL and Results panels. */
export class OpenedReport {
  readonly name: string
  readonly title: string
  /** The time between two automatic refreshes, or null for none. */
  readonly refreshSeconds: number | null
  readonly blocks: readonly BlockState[]
  /** The values of the parameters, as the user gave them when it opened. */
  readonly values: ReadonlyMap<string, string>
  /** The index of the block under the cursor. */
  focused = 0
  /** When the last refresh that went to its end did, by the clock of the services, or null. */
  refreshedAt: number | null = null
  /** Stops the refresh that is running, or null when there is none. */
  stop: (() => void) | null = null
  /** Gives up the next automatic refresh, or null when none is due. */
  unschedule: (() => void) | null = null
  /** Whether it was closed: nothing it still waits for matters any more. */
  ended = false
  /** The columns it was last drawn in. Only `drawDashboard` writes it. */
  columns = 80
  /** The first line of blocks in view. Only `drawDashboard` writes it. */
  first = 0

  constructor(
    name: string,
    title: string,
    refreshSeconds: number | null,
    blocks: readonly BlockState[],
    values: ReadonlyMap<string, string>,
  ) {
    this.name = name
    this.title = title
    this.refreshSeconds = refreshSeconds
    this.blocks = blocks
    this.values = values
  }

  /** Forgets what the queries gave: it came from a connection that is gone. */
  forget(): void {
    this.refreshedAt = null
    for (const state of this.blocks) {
      state.chart = null
      state.error = null
      state.cut = false
    }
  }

  /** Stops what runs and what is due. */
  end(): void {
    this.ended = true
    this.unschedule?.()
    this.unschedule = null
    this.stop?.()
  }
}

/** The report that is open, if any, and the refreshes that use the connection. */
export interface ReportState {
  opened: OpenedReport | null
  /** The refreshes that are not over: that of a report that was closed ends a little later. */
  refreshing: number
  /** Whether to refresh the report that is open once the refresh that is stopping is over. */
  again: boolean
}

/** No report is open when the app starts. */
export function createReportState(): ReportState {
  return { opened: null, refreshing: 0, again: false }
}

/** Closes the report that is open, and cancels its queries. The SQL and Results panels are back. */
export function closeReport({ report }: { readonly report: ReportState }): void {
  report.opened?.end()
  report.opened = null
}
