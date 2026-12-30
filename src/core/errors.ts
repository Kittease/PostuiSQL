/** Everything the server says about an error. Only the first three are always present. */
export interface PgErrorFields {
  /** `ERROR`, `FATAL` or `PANIC`, never translated. */
  readonly severity: string
  /** The five characters of the SQLSTATE, such as `42P01`. */
  readonly code: string
  readonly message: string
  readonly detail?: string | null
  readonly hint?: string | null
  /** Where the error is in the text that was sent, in characters, counted from 1. */
  readonly position?: number | null
  /** Where the error is in `internalQuery`, in characters, counted from 1. */
  readonly internalPosition?: number | null
  /** The statement a function ran, when the error comes from there. */
  readonly internalQuery?: string | null
  /** The call stack of the functions that were running. */
  readonly where?: string | null
  readonly schema?: string | null
  readonly table?: string | null
  readonly column?: string | null
  readonly dataType?: string | null
  readonly constraint?: string | null
  readonly file?: string | null
  readonly line?: number | null
  readonly routine?: string | null
}

/** An error reported by the server. Fields the server left out are null. */
export class PgError extends Error {
  readonly severity: string
  readonly code: string
  readonly detail: string | null
  readonly hint: string | null
  readonly position: number | null
  readonly internalPosition: number | null
  readonly internalQuery: string | null
  readonly where: string | null
  readonly schema: string | null
  readonly table: string | null
  readonly column: string | null
  readonly dataType: string | null
  readonly constraint: string | null
  readonly file: string | null
  readonly line: number | null
  readonly routine: string | null

  constructor(fields: PgErrorFields) {
    super(fields.message)
    this.name = "PgError"
    this.severity = fields.severity
    this.code = fields.code
    this.detail = fields.detail ?? null
    this.hint = fields.hint ?? null
    this.position = fields.position ?? null
    this.internalPosition = fields.internalPosition ?? null
    this.internalQuery = fields.internalQuery ?? null
    this.where = fields.where ?? null
    this.schema = fields.schema ?? null
    this.table = fields.table ?? null
    this.column = fields.column ?? null
    this.dataType = fields.dataType ?? null
    this.constraint = fields.constraint ?? null
    this.file = fields.file ?? null
    this.line = fields.line ?? null
    this.routine = fields.routine ?? null
  }
}

/**
 * Why there is no usable connection:
 *
 * - `unreachable`: the host did not answer.
 * - `timeout`: it took too long.
 * - `tls`: encryption failed, or the certificate of the server cannot be trusted.
 * - `password-missing`: the server asks for a password and none was given. Ask the user for it.
 * - `login`: the server asks for a login method we do not have, or could not prove that it knows
 *   the password.
 * - `protocol`: what answers does not follow the PostgreSQL protocol.
 * - `lost`: an open connection dropped.
 * - `closed`: we closed it ourselves.
 */
export type ConnectionProblem =
  "unreachable" | "timeout" | "tls" | "password-missing" | "login" | "protocol" | "lost" | "closed"

/**
 * A connection that could not be opened or is gone. A login the server refuses is a `PgError`
 * instead, with a code that starts with `28`.
 */
export class ConnectionError extends Error {
  readonly problem: ConnectionProblem

  constructor(problem: ConnectionProblem, message: string) {
    super(message)
    this.name = "ConnectionError"
    this.problem = problem
  }
}

/** Something PostuiSQL declined to do before asking the server, such as a write when read-only. */
export class RefusedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "RefusedError"
  }
}

const canceled = "57014"

/** The error for work that is cancelled before it reaches the server. */
export function cancelledError(): PgError {
  return new PgError({
    severity: "ERROR",
    code: canceled,
    message: "canceling statement due to user request",
  })
}

/** The error for work that ran longer than the time limit its caller gave. */
export function timedOutError(timeoutMs: number): PgError {
  return new PgError({
    severity: "ERROR",
    code: canceled,
    message: `canceling statement due to the time limit of ${timeoutMs} ms`,
  })
}

/** Tells whether an error means the work was cancelled or timed out, here or on the server. */
export function isCancelled(error: unknown): boolean {
  return error instanceof PgError && error.code === canceled
}
