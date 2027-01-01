// The process that has a SQLite file open, started by owner-process.ts. A call to SQLite blocks until
// it is done, and nothing in `node:sqlite` stops it: here it blocks nobody, and ending this process
// stops it.
//
// The native executable holds this module too, and starts itself again to run it. Importing it from
// another process does nothing.

import type { Row, Value } from "../../core/result.ts"
import {
  DatabaseFile,
  type Failure,
  failureOf,
  type ListedStatement,
  type ListOutcome,
  type Outcome,
  type RowPage,
  type RunOptions,
} from "./database-file.ts"

/** What the process is asked. It answers in the order it was asked. */
export type Question =
  | {
      readonly kind: "open"
      readonly file: string
      readonly readOnly: boolean
      readonly lockTimeoutMs: number
    }
  /** Runs the next statement of a text, and gives its first rows. */
  | {
      readonly kind: "run"
      readonly sql: string
      readonly params: readonly Value[]
      readonly options: RunOptions
    }
  /** Runs statements in one transaction, and gives their first rows. */
  | { readonly kind: "list"; readonly statements: readonly ListedStatement[] }
  /** Runs a statement once for each row of values, in the transaction that is open. */
  | {
      readonly kind: "rows"
      readonly sql: string
      readonly rows: readonly Row[]
      readonly paramTypes: readonly number[]
    }
  /** Gives the next rows of the last statement, or of the last list. */
  | { readonly kind: "more" }
  /** Forgets the rows that are left. */
  | { readonly kind: "drop" }
  /** Closes the file and ends the process, which is the answer. */
  | { readonly kind: "close" }

/** What the process answers. */
export interface Answer {
  /** Why it did not work, or null. */
  readonly failure: Failure | null
  /** For `open`: the version of SQLite. */
  readonly version: string
  /** For `run`: what the statement did, or null when the text had no other one. */
  readonly outcome: Outcome | null
  /** For `run`: where the statement ends in the text. */
  readonly end: number
  /** For `list` and `rows`. */
  readonly list: ListOutcome | null
  readonly page: RowPage
  /** Whether a transaction is open now. */
  readonly inTransaction: boolean
}

const noRows: RowPage = { rows: [], more: false }

let database: DatabaseFile | null = null

function opened(): DatabaseFile {
  if (database === null) {
    throw new Error("No file is open.")
  }
  return database
}

function answerTo(question: Question): Answer {
  const inTransaction = () => database?.inTransaction === true
  try {
    switch (question.kind) {
      case "open": {
        const { file, readOnly, lockTimeoutMs } = question
        database = new DatabaseFile({ file, readOnly, lockTimeoutMs })
        return {
          failure: null,
          version: database.version,
          outcome: null,
          end: 0,
          list: null,
          page: noRows,
          inTransaction: false,
        }
      }
      case "run": {
        const { sql, params, options } = question
        const done = opened().run(sql, params, options)
        return {
          failure: null,
          version: "",
          outcome: done === null ? null : done.outcome,
          end: done === null ? sql.length : done.end,
          list: null,
          page: opened().nextRows(),
          inTransaction: inTransaction(),
        }
      }
      case "list": {
        const list = opened().runList(question.statements)
        return {
          failure: null,
          version: "",
          outcome: null,
          end: 0,
          list,
          page: opened().nextRows(),
          inTransaction: inTransaction(),
        }
      }
      case "rows": {
        const { sql, rows, paramTypes } = question
        return {
          failure: null,
          version: "",
          outcome: null,
          end: 0,
          list: opened().runForRows(sql, rows, paramTypes),
          page: noRows,
          inTransaction: inTransaction(),
        }
      }
      case "more":
        return {
          failure: null,
          version: "",
          outcome: null,
          end: 0,
          list: null,
          page: opened().nextRows(),
          inTransaction: inTransaction(),
        }
      default:
        database?.dropRows()
        return {
          failure: null,
          version: "",
          outcome: null,
          end: 0,
          list: null,
          page: noRows,
          inTransaction: inTransaction(),
        }
    }
  } catch (error) {
    return {
      failure: failureOf(error),
      version: "",
      outcome: null,
      end: 0,
      list: null,
      page: noRows,
      inTransaction: inTransaction(),
    }
  }
}

const ignore = () => {}

function serve(): void {
  // `Ctrl+C` in a terminal reaches every process of it. Between two statements, PostuiSQL decides
  // whether to stop, as while an external editor has the terminal.
  process.on("SIGINT", ignore)
  process.on("message", (question: Question) => {
    if (question.kind === "close") {
      database?.close()
      process.disconnect?.()
      return
    }
    // During a statement, a command line that `Ctrl+C` stopped cannot end this process: it ends alone.
    process.off("SIGINT", ignore)
    const answer = answerTo(question)
    process.on("SIGINT", ignore)
    process.send?.(answer)
  })
  process.on("disconnect", () => process.exit(0))
}

if (process.connected) {
  serve()
}
