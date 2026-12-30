import type { RequestOptions } from "./connection.ts"
import type { Field, Notice, Row } from "./result.ts"

/** Consecutive rows of a result. */
export interface RowWindow {
  /** The index of the first row in the whole result, from 0. */
  readonly offset: number
  /** Shorter than asked at the end of the result, and empty past it. */
  readonly rows: readonly Row[]
}

/** Options of `DataService.open`. */
export interface OpenOptions extends RequestOptions {
  /**
   * How many rows the first window has, 200 unless given. The rows are only read once when the
   * windows asked for afterwards have the same size.
   */
  readonly windowSize?: number
}

/**
 * The outcome of a statement, with rows that are read a window at a time.
 *
 * A statement that cannot be read in windows, such as `UPDATE ... RETURNING`, has already run
 * exactly once: its rows are kept here, up to a limit.
 *
 * A window read again may come from the server again, and shows what others changed meanwhile.
 * Inside a transaction block, a request that is given up still runs to its end on the server:
 * cancelling it would break the transaction.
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
  /** How long the server took to give the last window it was asked for, in milliseconds. */
  readonly lastDurationMs: number
  /**
   * Reads at most `limit` rows from `offset`. Calls for the same rows share one request, which is
   * cancelled once all of them are aborted.
   */
  fetch(offset: number, limit: number, options?: RequestOptions): Promise<RowWindow>
  /** A quick guess of the count of rows, or null when there is none. */
  estimateCount(options?: RequestOptions): Promise<number | null>
  /**
   * The true count of rows, which can take long on a large table. For a statement that ran once,
   * the count of the rows that are kept.
   */
  countRows(options?: RequestOptions): Promise<number>
  /**
   * Takes note that rows were written with the same connection: the next windows and counts come from
   * the server. A statement that ran once does not run again, so its rows only change by `update`.
   *
   * @param update gives what a row became, or null when it was deleted.
   */
  refresh(update: (row: Row) => Row | null): void
  /** Cancels what is running and frees the rows. The connection stays open. */
  close(): Promise<void>
}
