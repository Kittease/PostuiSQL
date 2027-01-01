// What SQLite refuses, as errors that the rest of the program understands.
import {
  ConnectionError,
  RefusedError,
  ServerError,
  type ServerErrorFields,
  type ServerProblem,
} from "../../core/errors.ts"
import { visible } from "../../core/visible.ts"
import type { Failure } from "./database-file.ts"

const busy = 5
const locked = 6
const readOnly = 8
const interrupt = 9
const constraint = 19
const notADatabase = 26
/** A value of another type than that of a column of a `STRICT` table. */
const constraintDatatype = 3091
/** A journal to undo, or a log to read, which needs to write. */
const needsRecovery: ReadonlySet<number> = new Set([264, 776, 1288])

/** The names of the codes, as the documentation of SQLite gives them. */
const names: ReadonlyMap<number, string> = new Map([
  [1, "SQLITE_ERROR"],
  [2, "SQLITE_INTERNAL"],
  [3, "SQLITE_PERM"],
  [4, "SQLITE_ABORT"],
  [busy, "SQLITE_BUSY"],
  [locked, "SQLITE_LOCKED"],
  [7, "SQLITE_NOMEM"],
  [readOnly, "SQLITE_READONLY"],
  [interrupt, "SQLITE_INTERRUPT"],
  [10, "SQLITE_IOERR"],
  [11, "SQLITE_CORRUPT"],
  [12, "SQLITE_NOTFOUND"],
  [13, "SQLITE_FULL"],
  [14, "SQLITE_CANTOPEN"],
  [15, "SQLITE_PROTOCOL"],
  [17, "SQLITE_SCHEMA"],
  [18, "SQLITE_TOOBIG"],
  [constraint, "SQLITE_CONSTRAINT"],
  [20, "SQLITE_MISMATCH"],
  [21, "SQLITE_MISUSE"],
  [23, "SQLITE_AUTH"],
  [25, "SQLITE_RANGE"],
  [notADatabase, "SQLITE_NOTADB"],
  [264, "SQLITE_READONLY_RECOVERY"],
  [275, "SQLITE_CONSTRAINT_CHECK"],
  [517, "SQLITE_BUSY_SNAPSHOT"],
  [776, "SQLITE_READONLY_ROLLBACK"],
  [787, "SQLITE_CONSTRAINT_FOREIGNKEY"],
  [1288, "SQLITE_READONLY_CANTINIT"],
  [1299, "SQLITE_CONSTRAINT_NOTNULL"],
  [1544, "SQLITE_READONLY_DIRECTORY"],
  [1555, "SQLITE_CONSTRAINT_PRIMARYKEY"],
  [1811, "SQLITE_CONSTRAINT_TRIGGER"],
  [2067, "SQLITE_CONSTRAINT_UNIQUE"],
  [2579, "SQLITE_CONSTRAINT_ROWID"],
  [constraintDatatype, "SQLITE_CONSTRAINT_DATATYPE"],
])

/** The first 8 bits of an extended code say what it is a case of. */
function primary(code: number): number {
  return code & 0xff
}

function nameOf(code: number): string {
  return names.get(code) ?? names.get(primary(code)) ?? "SQLITE_ERROR"
}

function problemOf(code: number): ServerProblem {
  if (code === constraintDatatype) {
    return "value"
  }
  switch (primary(code)) {
    case readOnly:
      return "read-only"
    case interrupt:
      return "cancelled"
    case 3:
    case 23:
      return "permission"
    case constraint:
      return "constraint"
    case 20:
      return "value"
    default:
      return "other"
  }
}

/** An error reported by SQLite. */
export class SqliteError extends ServerError {
  readonly #problem: ServerProblem

  constructor(fields: ServerErrorFields, problem: ServerProblem) {
    super(fields)
    this.name = "SqliteError"
    this.#problem = problem
  }

  override get problem(): ServerProblem {
    return this.#problem
  }
}

/** What a message of SQLite tells about the place of an error. */
interface Place {
  readonly table: string | null
  readonly column: string | null
  readonly constraint: string | null
}

/** Reads the texts of SQLite, which has no other way to name what refused a row. */
function placeOf(message: string): Place {
  const check = /^CHECK constraint failed: (.+)$/s.exec(message)?.[1]
  if (check !== undefined) {
    return { table: null, column: null, constraint: check }
  }
  const columns =
    /^(?:UNIQUE|NOT NULL) constraint failed: (.+)$/s.exec(message)?.[1] ??
    /^cannot store \w+ value in \w+ column (.+)$/s.exec(message)?.[1]
  // `index 'name'`, for an index on expressions.
  const index = /^index '(.*)'$/s.exec(columns ?? "")?.[1]
  if (columns === undefined || index !== undefined) {
    return { table: null, column: null, constraint: index ?? null }
  }
  // Names are not quoted. One with a dot or a comma cannot be told from two: then nothing is said.
  const [first = "", ...others] = columns.split(", ")
  const [table = "", column = "", ...rest] = first.split(".")
  if (column === "" || rest.length > 0) {
    return { table: null, column: null, constraint: null }
  }
  return { table, column: others.length === 0 ? column : null, constraint: null }
}

function sqliteError(code: number, message: string, problem = problemOf(code)): SqliteError {
  const place = placeOf(message)
  return new SqliteError(
    {
      code: nameOf(code),
      message,
      detail: null,
      hint: null,
      position: null,
      where: null,
      schema: null,
      table: place.table,
      column: place.column,
      constraint: place.constraint,
    },
    problem,
  )
}

/** A time as the sentences say it: `5 s`, or `200 ms`. */
function duration(ms: number): string {
  return ms >= 1000 ? `${Math.round(ms / 100) / 10} s` : `${ms} ms`
}

/** The error of a statement that failed. */
export function statementError({ reason, code, message }: Failure, lockTimeoutMs: number): Error {
  if (reason === "read-only") {
    return sqliteError(code, message, "read-only")
  }
  if (reason !== "sqlite" && reason !== "log") {
    return new RefusedError(message)
  }
  switch (primary(code)) {
    case busy:
    case locked:
      return sqliteError(
        code,
        `The file is locked: another program is using it, and was not done after ${duration(lockTimeoutMs)}. Try again when it is.`,
      )
    default:
      return sqliteError(code, message)
  }
}

/**
 * Why a file could not be opened, as a sentence that names it. A `RefusedError` when it could be, but
 * not kept read-only.
 */
export function openingError(
  { reason, code, message }: Failure,
  path: string,
  lockTimeoutMs: number,
): ConnectionError | RefusedError {
  const file = visible(path)
  const unreachable = (sentence: string) => new ConnectionError("unreachable", sentence)
  switch (reason) {
    case "missing":
      return unreachable(`There is no file ${file}. Check its path: PostuiSQL does not create it.`)
    case "folder":
      return unreachable(`${file} is a folder. Give the path of a SQLite file.`)
    case "denied":
      return unreachable(`${file} cannot be read: ${message}.`)
    case "log":
      return unreachable(
        `${file} is in WAL mode: to read it, SQLite needs two files beside it, which end with -wal and -shm, and it can neither open nor create them. Get the right to write in that folder, or copy the file to another one, together with its -wal file if there is one.`,
      )
    case "refused":
      return new RefusedError(message)
  }
  if (needsRecovery.has(code)) {
    return unreachable(
      `${file} was left in the middle of a change by a program that stopped. That change must be undone before the file can be read, and this connection is read-only. Open the file once with a profile that can write, then try again.`,
    )
  }
  switch (primary(code)) {
    case notADatabase:
      return unreachable(`${file} is not a SQLite database, or it is encrypted.`)
    case busy:
    case locked:
      return unreachable(
        `${file} is locked: another program is using it, and was not done after ${duration(lockTimeoutMs)}. Try again when it is.`,
      )
    default:
      return unreachable(`${file} cannot be opened: ${message}.`)
  }
}

/** The error of a statement that was stopped, with what was lost. */
export function stoppedError(timeoutMs: number | null, losses: readonly string[]): SqliteError {
  const message =
    timeoutMs === null
      ? "The statement was cancelled."
      : `The statement was stopped after its time limit of ${timeoutMs} ms.`
  return sqliteError(interrupt, [message, ...losses].join(" "))
}
