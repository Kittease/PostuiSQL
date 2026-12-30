import type { RequestOptions } from "./connection.ts"
import type { Field, Notice, Row } from "./result.ts"

/** Consecutive rows of a result. */
export interface RowWindow {
  /** The index of the first row in the whole result, from 0. */
  readonly offset: number
  /** Shorter than asked at the end of the result, and empty past it. */
  readonly rows: readonly Row[]
}

/**
 * The outcome of a statement, with rows that are read a window at a time.
 *
 * A statement that cannot be read in windows, such as `UPDATE ... RETURNING`, has already run
 * exactly once: its rows are kept here, up to a limit.
 */
export interface DataSource {
  /** The statement as the user wrote it. */
  readonly sql: string
  /** Empty when the statement returns no rows. */
  readonly fields: readonly Field[]
  /** The command tag, such as `UPDATE 3`, or null when rows are read in windows. */
  readonly command: string | null
  readonly notices: readonly Notice[]
  /** True when the statement ran once and returned more rows than are kept. */
  readonly truncated: boolean
  /** How long the last request to the server took. */
  readonly lastDurationMs: number
  /** Reads at most `limit` rows from `offset`. */
  fetch(offset: number, limit: number, options?: RequestOptions): Promise<RowWindow>
  /** A quick guess of the count of rows, or null when there is none. */
  estimateCount(options?: RequestOptions): Promise<number | null>
  /** The true count of rows, which can take long on a large table. */
  countRows(options?: RequestOptions): Promise<number>
  /** Cancels what is running and frees the rows. The connection stays open. */
  close(): Promise<void>
}
