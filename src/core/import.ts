import type { Column, Relation } from "./catalog.ts"
import type { Row } from "./result.ts"

/** Rows to add to a table, such as those of a file. */
export interface RowImport {
  readonly relation: Relation
  /** The columns that receive the values. The others take their default. */
  readonly columns: readonly Column[]
  /** The values of each row, as text, in the order of `columns`. */
  readonly rows: readonly Row[] | RowSource
}

/**
 * Rows that can be read several times from the first one, such as those of a file that is too long
 * to be in memory at once.
 */
export interface RowSource {
  /** Starts from the first row. Several readers can be open at the same time. */
  open(): RowReader
}

/**
 * Gives the rows of a source, in order. It does not wait, since its rows are in memory or on a disk:
 * whoever reads many of them lets the program do something else with `nextTurn`.
 */
export interface RowReader {
  /**
   * The next rows, in any number, or null after the last one. When it throws, no row of the
   * source must be written, those given before included.
   */
  next(): readonly Row[] | null
  /** Ends the reading. Safe to call twice. */
  close(): void
}

function isSource(rows: readonly Row[] | RowSource): rows is RowSource {
  return !Array.isArray(rows)
}

/** Every row, for an import that needs all of them in memory. Throws the error of the source. */
export function allRows(rows: readonly Row[] | RowSource): readonly Row[] {
  if (!isSource(rows)) {
    return rows
  }
  const all: Row[] = []
  const reader = rows.open()
  try {
    for (let some = reader.next(); some !== null; some = reader.next()) {
      for (const row of some) {
        all.push(row)
      }
    }
  } finally {
    reader.close()
  }
  return all
}

/** The same rows as a source, when they are in memory. */
export function sourceOf(rows: readonly Row[] | RowSource): RowSource {
  if (isSource(rows)) {
    return rows
  }
  return {
    open: () => {
      let left = rows.length > 0
      return {
        next: () => {
          const isFirst = left
          left = false
          return isFirst ? rows : null
        },
        close: () => {},
      }
    },
  }
}

/** Lets the program read its sockets, its keys and run its timers, in the middle of long work. */
export function nextTurn(): Promise<void> {
  return new Promise((resolve) => {
    setImmediate(resolve)
  })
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
