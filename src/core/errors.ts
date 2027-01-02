/**
 * What an error of a server means, whatever the engine:
 *
 * - `read-only`: a write where only reading is allowed.
 * - `login`: the server does not let this user in, for another reason than the password.
 * - `wrong-password`: the password was refused. Another one could work.
 * - `cancelled`: the statement was cancelled, or ran longer than its time limit.
 * - `permission`: the user has no right to do it.
 * - `constraint`: a constraint refuses the row.
 * - `value`: the type of the column or of the parameter does not take the value.
 * - `locked`: another session held what the statement needs, for longer than it could wait.
 * - `other`: anything else.
 */
export type ServerProblem =
  | "read-only"
  | "login"
  | "wrong-password"
  | "cancelled"
  | "permission"
  | "constraint"
  | "value"
  | "locked"
  | "other"

/** What every engine says about an error of its server. */
export interface ServerErrorFields {
  /** The code of the server, to show it. What it means is in `problem`. */
  readonly code: string
  readonly message: string
  readonly detail: string | null
  readonly hint: string | null
  /** Where the error is in the text that was sent, in characters, counted from 1. */
  readonly position: number | null
  /** What the server was running, such as the call stack of its functions. */
  readonly where: string | null
  /** The table that the error is about, when the server tells, with its schema. */
  readonly schema: string | null
  readonly table: string | null
  /** Its column that the error is about, when the server tells. */
  readonly column: string | null
  /** The name of the constraint that refuses the row, when the server tells. */
  readonly constraint: string | null
}

/**
 * An error reported by a server. Each engine has its own class, which extends this one. Read
 * `problem` to know what it means: the codes are not the same from one engine to another.
 */
export abstract class ServerError extends Error {
  readonly code: string
  readonly detail: string | null
  readonly hint: string | null
  readonly position: number | null
  readonly where: string | null
  readonly schema: string | null
  readonly table: string | null
  readonly column: string | null
  readonly constraint: string | null

  constructor(fields: ServerErrorFields) {
    super(fields.message)
    this.name = "ServerError"
    this.code = fields.code
    this.detail = fields.detail
    this.hint = fields.hint
    this.position = fields.position
    this.where = fields.where
    this.schema = fields.schema
    this.table = fields.table
    this.column = fields.column
    this.constraint = fields.constraint
  }

  /** What the error means. Not a field: those are what the server said. */
  abstract get problem(): ServerProblem
}

/** Everything PostgreSQL says about an error. Only the first three are always present. */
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

const canceled = "57014"

/** What a SQLSTATE means. Its first two characters are its class. */
function problemOf(code: string): ServerProblem {
  switch (code) {
    case "25006":
      return "read-only"
    case "28P01":
      return "wrong-password"
    case canceled:
      return "cancelled"
    case "42501":
      return "permission"
    case "55P03":
      return "locked"
  }
  switch (code.slice(0, 2)) {
    case "22":
      return "value"
    case "23":
      return "constraint"
    case "28":
      return "login"
    default:
      return "other"
  }
}

/** An error reported by PostgreSQL. Fields the server left out are null. */
export class PgError extends ServerError {
  readonly severity: string
  readonly internalPosition: number | null
  readonly internalQuery: string | null
  readonly dataType: string | null
  readonly file: string | null
  readonly line: number | null
  readonly routine: string | null

  constructor(fields: PgErrorFields) {
    super({
      code: fields.code,
      message: fields.message,
      detail: fields.detail ?? null,
      hint: fields.hint ?? null,
      position: fields.position ?? null,
      where: fields.where ?? null,
      schema: fields.schema ?? null,
      table: fields.table ?? null,
      column: fields.column ?? null,
      constraint: fields.constraint ?? null,
    })
    this.name = "PgError"
    this.severity = fields.severity
    this.internalPosition = fields.internalPosition ?? null
    this.internalQuery = fields.internalQuery ?? null
    this.dataType = fields.dataType ?? null
    this.file = fields.file ?? null
    this.line = fields.line ?? null
    this.routine = fields.routine ?? null
  }

  override get problem(): ServerProblem {
    return problemOf(this.code)
  }
}

/**
 * Why there is no usable connection:
 *
 * - `unreachable`: the host did not answer, or the SSH server that leads to it could not be used.
 * - `timeout`: it took too long.
 * - `ssh-login`, `ssh-host-key`: `ssh` needs an answer of the user, to log in to the SSH server or to
 *   trust its new key. Let it ask in a terminal: we never see the answer.
 * - `tls`: encryption failed, or the certificate of the server cannot be trusted.
 * - `password-missing`: the server asks for a password and none was given. Ask the user for it.
 * - `login`: the server asks for a login method we do not have, could not prove that it knows the
 *   password, or is not the one that presented the certificate.
 * - `protocol`: what answers does not follow the PostgreSQL protocol.
 * - `lost`: an open connection dropped.
 * - `closed`: we closed it ourselves.
 */
export type ConnectionProblem =
  | "unreachable"
  | "timeout"
  | "ssh-login"
  | "ssh-host-key"
  | "tls"
  | "password-missing"
  | "login"
  | "protocol"
  | "lost"
  | "closed"

/**
 * A connection that could not be opened or is gone. A login the server refuses is a
 * `ServerError` instead, whose `problem` is `login` or `wrong-password`.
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
  return error instanceof ServerError && error.problem === "cancelled"
}
