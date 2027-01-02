// What an engine tells about the sessions of its server, and how it stops one of them.
import type { Connection, RequestOptions } from "./connection.ts"
import { RefusedError } from "./errors.ts"
import type { Value } from "./result.ts"

/**
 * What a session is doing:
 *
 * - `waiting`: its statement waits for a lock.
 * - `running`: its statement runs.
 * - `in-transaction`: it runs nothing, and its transaction is open.
 * - `failed-transaction`: the same, after an error that only leaves `ROLLBACK`.
 * - `idle`: it runs nothing and has no transaction.
 * - `hidden`: the server does not tell.
 */
export type SessionState =
  "waiting" | "running" | "in-transaction" | "failed-transaction" | "idle" | "hidden"

/**
 * Who a session works for: a program that connected (`client`), the server itself (`server`), or a
 * task of the server that it lets somebody cancel, such as an autovacuum (`server-task`).
 */
export type SessionOrigin = "client" | "server" | "server-task"

/** What can be asked of a session: to cancel its statement, or to end it. */
export type SessionStop = "cancel" | "end"

/** A session of a server, as it was when the list was read. */
export interface ServerSession {
  /** Its number on the server, as `Connection.sessionId`. */
  readonly id: number
  /**
   * When it started, in UTC and to the last digit that the server keeps. Null when hidden, and when
   * the server does not keep it.
   */
  readonly startedAt: string | null
  readonly origin: SessionOrigin
  readonly user: string | null
  readonly database: string | null
  /** What the program calls itself. For a process of the server, what it does. */
  readonly application: string | null
  /** The address that it comes from. Null for a local socket, and when nobody tells. */
  readonly client: string | null
  readonly state: SessionState
  /** For how long it has been in that state. One that waits counts from the start of its statement. */
  readonly stateSeconds: number | null
  /**
   * For how long its transaction has been open, that of a single statement included. Null without
   * one, and when the server does not tell.
   */
  readonly transactionSeconds: number | null
  /**
   * The sessions that hold what it waits for. It can be empty while the session waits: a transaction
   * that was prepared holds locks without a session, and a server does not tell of every lock.
   */
  readonly blockedBy: readonly number[]
  /**
   * What it runs, or the last one that it ran when the server keeps it. The server can cut it. Ask
   * `hasPassword` of `src/sql` before you show it.
   */
  readonly statement: string | null
  /** Tells this statement from the next one of the session. Only the engine understands it. */
  readonly statementId: string | null
}

/** The sessions of a server. */
export interface SessionList {
  /** Those to look at first come first. The one of the connection that asked is left out. */
  readonly sessions: readonly ServerSession[]
  /** What the account cannot see and which right shows it, in sentences. Null when it sees all. */
  readonly missing: string | null
}

/** How an engine lists the sessions of its server, and stops them. */
export interface SessionRules {
  readonly list: (connection: Connection, options: RequestOptions) => Promise<SessionList>
  /** The statement that `stop` sends, laid out to be read before it is confirmed. */
  readonly stopSql: (session: ServerSession, how: SessionStop) => string
  /** What is lost and what stays, in sentences, for who has to confirm it. */
  readonly effect: (session: ServerSession, how: SessionStop) => string
  /**
   * Asks the server to stop a session of the list. False when it is over already, or when it has gone
   * on to another statement than the one to cancel: nothing is then stopped. True says that the server
   * was asked, as the end can take a while.
   *
   * Rejects with a `RefusedError` before anything is sent when the target is read-only and for what
   * `whyNotStopped` refuses, and with a `ServerError` when the account has no right to.
   */
  readonly stop: (
    connection: Connection,
    session: ServerSession,
    how: SessionStop,
  ) => Promise<boolean>
}

/** Why a session can be neither asked about nor stopped in that way, as a sentence. Null when it can. */
export function whyNotStopped(session: ServerSession, how: SessionStop): string | null {
  const { id, origin, state } = session
  if (state === "hidden") {
    return `What session ${id} does is hidden, so it can be neither cancelled nor ended.`
  }
  if (origin === "server" || (origin === "server-task" && how === "end")) {
    return `Session ${id} belongs to the server itself, which needs it.`
  }
  if (how === "cancel" && state !== "running" && state !== "waiting") {
    return `Session ${id} runs nothing, so there is no statement to cancel.`
  }
  return null
}

/** Throws the `RefusedError` of `SessionRules.stop`, for every engine. */
export function checkStop({ target }: Connection, session: ServerSession, how: SessionStop): void {
  if (target.readOnly) {
    throw new RefusedError("This profile is read-only. Nothing was stopped.")
  }
  const reason = whyNotStopped(session, how)
  if (reason !== null) {
    throw new RefusedError(reason)
  }
}

/** A duration of a server, such as `12.9`, for the fields of a session. */
export function wholeSeconds(seconds: Value | undefined): number | null {
  // The clock of the server can be set back.
  return seconds ? Math.max(0, Math.floor(Number(seconds))) : null
}

/**
 * The sessions of a text such as `8151,8170`, for `blockedBy`. A server can repeat one, and gives 0
 * for a transaction that was prepared.
 */
export function idsIn(lockers: Value | undefined): number[] {
  const ids: number[] = []
  for (const text of (lockers ?? "").split(",")) {
    const id = Number(text)
    if (id !== 0 && !ids.includes(id)) {
      ids.push(id)
    }
  }
  return ids
}

/** Those to look at first come first. */
const ranks: Readonly<Record<SessionState, number>> = {
  waiting: 0,
  running: 1,
  "in-transaction": 2,
  "failed-transaction": 3,
  idle: 4,
  hidden: 5,
}

/** The order of a `SessionList`: by state, then the longest time in it first. */
export function inSessionOrder(sessions: readonly ServerSession[]): readonly ServerSession[] {
  return sessions.toSorted(
    (a, b) =>
      ranks[a.state] - ranks[b.state] ||
      (b.stateSeconds ?? -1) - (a.stateSeconds ?? -1) ||
      a.id - b.id,
  )
}
