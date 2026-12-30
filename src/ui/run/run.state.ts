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

/** Why a run stopped before its end. */
export interface RunFailure {
  readonly sql: string
  /** Which statement of the run failed, from 1. */
  readonly number: number
  /** What the status line says. */
  readonly message: string
  readonly detail: string | null
  readonly hint: string | null
}

/** The statements that run from the SQL panel, and what the last ones gave. */
export interface RunState {
  /** Whether statements run, or wait for the user to confirm them. No other can start meanwhile. */
  running: boolean
  /**
   * What the statements of the last run gave, in their order, up to the one that failed. Only the
   * last one still has its rows. A run that fails at once leaves those of the run before.
   */
  results: readonly StatementResult[]
  /** What was open when `results` came, to know whether the next ones are about the same buffer. */
  buffer: string
  /** What stopped the last run, or null when it went to its end or was cancelled. */
  failure: RunFailure | null
  /** How the last run ended, as the status line said it, or null. */
  outcome: string | null
}

/** Before anything runs. */
export function createRunState(): RunState {
  return { running: false, results: [], buffer: "", failure: null, outcome: null }
}
