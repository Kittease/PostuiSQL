import type { Report, ReportBlock, ReportParam, Scope } from "../../core/index.ts"
import { visible } from "../../core/index.ts"
import type { ChartData } from "../charts/data.ts"
import { TableScroll } from "../charts/scrolled-table.ts"

/** What a block is about to do. `idle` when nothing is asked of it. */
export type BlockActivity = "idle" | "waiting" | "running"

/** A block of the report that is open, and what its query gave. */
export interface BlockState {
  /** Tells it from the others while the report is open, wherever it is moved. */
  readonly id: number
  /** The block as the file has it. */
  block: ReportBlock
  /** What it is called: its title, or else its snippet or its number. */
  title: string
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

/** What a block is called: its title, or else its snippet or its number. */
function titleOf({ title, source }: ReportBlock, index: number): string {
  const name = source.kind === "snippet" ? source.name : `Block ${index + 1}`
  return visible(title.trim() === "" ? name : title.trim())
}

/** Where a block was last drawn, counted from the top left of the report. */
export interface BlockPlace {
  /** Its index in the report. */
  readonly block: number
  readonly x: number
  readonly y: number
  readonly columns: number
  readonly rows: number
}

/** The report that is open in place of the SQL and Results panels. */
export class OpenedReport {
  readonly scope: Scope
  readonly name: string
  readonly title: string
  /** The time between two automatic refreshes, or null for none. */
  readonly refreshSeconds: number | null
  /** The values that the file gives to parameters. */
  params: readonly ReportParam[]
  /** The blocks of the file, in its order. Only `setBlocks` replaces them. */
  blocks: readonly BlockState[] = []
  /** The values of the parameters, as the user gave them when it opened or when a block came. */
  values: ReadonlyMap<string, string>
  /** Resolves when the changes made so far are in the file: they are written one by one. */
  saving: Promise<void> = Promise.resolve()
  /** The index of the block under the cursor. */
  focused = 0
  /**
   * How far the block under the cursor is scrolled while it is shown alone, or null while all the
   * blocks are shown. The file does not have it.
   */
  zoom: TableScroll | null = null
  /** When the last refresh that went to its end did, by the clock of the services, or null. */
  refreshedAt: number | null = null
  /** Stops the refresh that is running, or null when there is none. */
  stop: (() => void) | null = null
  /** Gives up the next automatic refresh, or null when none is due. */
  unschedule: (() => void) | null = null
  /** Whether the time of an automatic refresh came while its connection was behind. */
  isDue = false
  /** Whether it was closed: nothing it still waits for matters any more. */
  ended = false
  /** The columns it was last drawn in. Only `drawDashboard` writes it. */
  columns = 80
  /** The first line of blocks in view. Only `drawDashboard` writes it. */
  first = 0
  /** Where the blocks in view are, for the mouse. Only `drawDashboard` writes it. */
  places: readonly BlockPlace[] = []

  /** How many blocks it has had, to number the next one. */
  private added = 0

  constructor(report: Report, values: ReadonlyMap<string, string>) {
    this.scope = report.scope
    this.name = report.name
    this.title = visible(report.title)
    this.refreshSeconds = report.refreshSeconds
    this.params = report.params
    this.values = values
  }

  /** Makes the state of a block that has not run. `setBlocks` then puts it in the report. */
  newBlock(block: ReportBlock, sql: string | null): BlockState {
    this.added++
    return {
      id: this.added,
      block,
      title: "",
      sql,
      activity: "idle",
      chart: null,
      error: null,
      cut: false,
    }
  }

  /** Replaces the blocks. The cursor stays on the same one, or else at the same place. */
  setBlocks(blocks: readonly BlockState[]): void {
    const current = this.blocks.at(this.focused)?.id
    this.blocks = blocks
    for (const [index, state] of blocks.entries()) {
      state.title = titleOf(state.block, index)
    }
    const at = blocks.findIndex(({ id }) => id === current)
    this.focused = at >= 0 ? at : Math.max(0, Math.min(this.focused, blocks.length - 1))
    if (blocks.length === 0) {
      this.zoom = null
    }
  }

  /** Shows the block under the cursor alone, from the start of its rows. */
  zoomBlock(): void {
    if (this.blocks.length > 0) {
      this.zoom = new TableScroll()
    }
  }

  /** What the keys scroll: the block that is shown alone, when it has a table. */
  scrolled(): TableScroll | null {
    const state = this.blocks.at(this.focused)
    const hasTable = state?.error === null && (state.chart?.table ?? null) !== null
    return hasTable ? this.zoom : null
  }

  /** The blocks as the file has them. */
  written(): ReportBlock[] {
    return this.blocks.map(({ block }) => block)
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
