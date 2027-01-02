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

/** Rows that can be read several times from the first one, such as those of a file. */
export interface RowSource {
  /** Starts from the first row. Several readers can be open at the same time. */
  open(): Promise<RowReader>
}

/** Gives the rows of a source, in order. */
export interface RowReader {
  /**
   * The next rows, in any number above 0, or null after the last one. When it rejects, no row of the
   * source must be written, those given before included.
   */
  next(): Promise<readonly Row[] | null>
  /** Ends the reading. Safe to call twice. */
  close(): Promise<void>
}

/** Rows to add to a table, which are too many to be in memory at once. */
export interface SourceImport {
  readonly relation: Relation
  /** The columns that receive the values. The others take their default. */
  readonly columns: readonly Column[]
  /** Gives the values of each row, as text, in the order of `columns`. */
  readonly source: RowSource
}

/** Reads every row of a source, for an import that needs all of them. */
export async function rowsOfSource(source: RowSource): Promise<readonly Row[]> {
  const reader = await source.open()
  try {
    const all: Row[] = []
    for (let rows = await reader.next(); rows !== null; rows = await reader.next()) {
      for (const row of rows) {
        all.push(row)
      }
    }
    return all
  } finally {
    await reader.close()
  }
}

/** A source of rows that are in memory. */
export function sourceOfRows(rows: readonly Row[]): RowSource {
  return {
    open: async () => {
      let left = rows.length > 0
      return {
        next: async () => {
          const isFirst = left
          left = false
          return isFirst ? rows : null
        },
        close: async () => {},
      }
    },
  }
}

/** How far an import is. */
export interface ImportProgress {
  /**
   * `writing`, then `locating` when the server refused some rows: it can only say which one after
   * reading them again in smaller groups. Nothing is written then.
   */
  readonly phase: "writing" | "locating"
  /** How many rows were sent to the server so far. */
  readonly rows: number
}

/** Options of `DataService.importRows` and `DataService.importSource`. */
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
