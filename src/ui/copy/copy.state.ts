import type { Field, Row } from "../../core/index.ts"
import type { RowSource } from "../queue/projection.ts"

/** Rows that were copied from a grid, whole: hidden columns are there too. */
export interface CopiedRows {
  /** One for each value of a row, in the same order. */
  readonly fields: readonly Field[]
  /** The values as the server sent them. */
  readonly rows: readonly Row[]
  /** The tables they come from, as `state.sources` had them. */
  readonly sources: readonly RowSource[]
}

/** The last press of the key that copies, for a second one just after it to mean the row. */
export interface CopyPress {
  /** The cell of the cursor. */
  readonly row: number
  readonly column: number
  /** By the clock of the services. */
  readonly at: number
  /** Whether it copied one value. When it copied rows, the second press has nothing to add. */
  readonly single: boolean
}

/** What was copied from the grid. */
export interface CopyState {
  /** The rows copied last, to paste them as new rows. Copying one value leaves them. */
  rows: CopiedRows | null
  /**
   * The rows being read to be copied: whether they are now in `rows`. Null when none are, and `rows` can
   * be used at once.
   */
  reading: Promise<boolean> | null
  /** Null once a second press was taken. */
  press: CopyPress | null
  /** How many copies were started: one that is not the last gives way. */
  started: number
  /** The id of the message about the last copy, which the next one replaces. */
  message: number | null
}

/** Nothing was copied. */
export function createCopyState(): CopyState {
  return { rows: null, reading: null, press: null, started: 0, message: null }
}
