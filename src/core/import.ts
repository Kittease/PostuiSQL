import type { Column, Relation } from "./catalog.ts"
import type { Row } from "./result.ts"

/** Rows to add to a table, such as those of a file. */
export interface RowImport {
  readonly relation: Relation
  /** The columns that receive the values. The others take their default. */
  readonly columns: readonly Column[]
  /** The values of each row, as text, in the order of `columns`. */
  readonly rows: readonly Row[]
}

/** How far an import is. */
export interface ImportProgress {
  /**
   * `writing`, then `locating` when the server refused some rows: it only says which one after
   * reading them again in smaller groups. Nothing is written then.
   */
  readonly phase: "writing" | "locating"
  /** How many rows the server has taken so far. */
  readonly rows: number
}

/** Options of `DataService.importRows`. */
export interface ImportOptions {
  /** Cancels the import, which then writes nothing. */
  readonly signal?: AbortSignal
  readonly onProgress?: (progress: ImportProgress) => void
}

/**
 * Names the row that was refused. Nothing was written, for it or for the others, unless `written`
 * says otherwise.
 */
export interface ImportFailure {
  readonly ok: false
  /** The first row that can be at fault, from 1. */
  readonly firstRow: number
  /** The last one: the same row, unless the server did not say which one of several. */
  readonly lastRow: number
  /** The column at fault, or several separated by commas for a key, when it is known. */
  readonly column: string | null
  /** A sentence for the user. */
  readonly message: string
  /**
   * How many rows stay written all the same, the first ones, in a table that cannot undo them
   * (`Relation.withoutRollback`). They must not be imported again. Absent when none does.
   */
  readonly written?: number
}

/** The outcome of an import: every row was written, or none. */
export type ImportResult =
  | {
      readonly ok: true
      /** How many rows the table received. A trigger can leave some out. */
      readonly count: number
    }
  | ImportFailure
