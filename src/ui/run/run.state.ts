import type { DataSource, Field, Notice } from "../../core/index.ts"

/** What a statement gave. */
export interface StatementResult {
  /** Tells it apart from the result of any other run, even of the same statement. */
  readonly id: number
  /** The statement as the user wrote it. */
  readonly sql: string
  /** Empty when it returns no rows. */
  readonly fields: readonly Field[]
  /** Its rows, or null when it returns none or when another statement of the run came after it. */
  readonly source: DataSource | null
  /** The command tag, such as `UPDATE 3`. Only `SELECT` when the rows are read in windows. */
  readonly command: string
  /** How long the server took, in milliseconds. */
  readonly durationMs: number
  /** What the server said while it ran. */
  readonly notices: readonly Notice[]
}

/** Why a run stopped before its end, or why its rows were taken away. */
export interface RunFailure {
  readonly sql: string
  /** Which statement of the run failed, from 1. */
  readonly number: number
  /** What the status line says. */
  readonly message: string
  readonly detail: string | null
  readonly hint: string | null
  /** Whether it worked, and the table changed since: its rows are to be read again. */
  readonly outdated: boolean
}

/**
 * The statements that run from the SQL panel, and what the last ones gave. `results` and `failure`
 * are those of the active buffer.
 */
export interface RunState {
  /** Whether statements run, or wait for the user to confirm them. No other can start meanwhile. */
  running: boolean
  /** The id of the buffer whose statements run, or ran last. It gets the results. */
  buffer: number
  /**
   * What the statements of the last run gave, in their order, up to the one that failed. Only the
   * last one still has its rows. A run that fails at once leaves those of the run before.
   */
  results: readonly StatementResult[]
  /** What stopped the last run, or null when it went to its end or was cancelled. */
  failure: RunFailure | null
  /** How the last run ended, as the status line said it, or null. */
  outcome: string | null
}

/** Before anything runs. */
export function createRunState(): RunState {
  return { running: false, buffer: 0, results: [], failure: null, outcome: null }
}
