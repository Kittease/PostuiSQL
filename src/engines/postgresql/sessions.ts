// The sessions of a server of PostgreSQL, from `pg_stat_activity`, and how one of them is stopped.
import {
  type Connection,
  checkStop,
  inSessionOrder,
  type RequestOptions,
  type ServerSession,
  type SessionList,
  type SessionOrigin,
  type SessionRules,
  type SessionState,
  type SessionStop,
  type Value,
} from "../../core/index.ts"

/** A time as `stopSql` compares it: to the microsecond, whatever the settings of the session. */
function exactTime(column: string): string {
  return `pg_catalog.to_char(pg_catalog.timezone('UTC', ${column}), 'YYYY-MM-DD HH24:MI:SS.US"+00"')`
}

/** The clock goes on in a transaction, where `now()` does not. */
function secondsSince(column: string): string {
  return `pg_catalog.date_part('epoch', pg_catalog.clock_timestamp() - ${column})`
}

/**
 * `pg_blocking_pids` stops the lock manager of the server for a moment, so it is only asked for what
 * waits for a lock. Without the right to see a session, all but its id, its role, its database and
 * its application is NULL, and its statement is a sentence of the server.
 */
const listSql = `
SELECT a.pid, ${exactTime("a.backend_start")}, a.backend_type, a.usename, a.datname,
  a.application_name, pg_catalog.host(a.client_addr), a.state,
  ${secondsSince("a.state_change")}, ${secondsSince("a.xact_start")},
  CASE WHEN a.wait_event_type = 'Lock'
    THEN pg_catalog.array_to_string(pg_catalog.pg_blocking_pids(a.pid), ',') END,
  a.query, ${exactTime("a.query_start")}
FROM pg_catalog.pg_stat_activity AS a
WHERE a.pid <> pg_catalog.pg_backend_pid()`

const withoutRight =
  "What the sessions of other roles do is hidden. The role pg_read_all_stats shows it."

const withoutTracking = "What some sessions do is hidden, because track_activities is off for them."

async function list(connection: Connection, options: RequestOptions): Promise<SessionList> {
  const results = await connection.query(listSql, options)
  const sessions: ServerSession[] = []
  let missing: string | null = null
  for (const row of results.at(-1)?.rows ?? []) {
    const [id, startedAt, type, user, database, name, client, state, inState, open] = row
    const [lockers, statement, statementId] = row.slice(10)
    if (!startedAt) {
      missing = withoutRight
    } else if (state === "disabled") {
      missing ??= withoutTracking
    }
    const now = startedAt ? stateOf(state, lockers) : "hidden"
    const origin = originOf(type, database)
    sessions.push({
      id: Number(id),
      startedAt: startedAt ?? null,
      origin,
      user: user ?? null,
      database: database ?? null,
      application: (origin === "client" ? name : type) || null,
      client: client ?? null,
      state: now,
      stateSeconds: wholeSeconds(inState),
      transactionSeconds: wholeSeconds(open),
      blockedBy: now === "waiting" ? idsIn(lockers) : [],
      statement: (now === "hidden" ? null : statement) || null,
      statementId: statementId ?? null,
    })
  }
  return { sessions: inSessionOrder(sessions), missing }
}

function stateOf(state: Value | undefined, lockers: Value | undefined): SessionState {
  switch (state) {
    case "active":
    case "fastpath function call":
      // Nobody is left in the list when the lock was given while the server was asked.
      return lockers ? "waiting" : "running"
    case "idle in transaction":
      return "in-transaction"
    case "idle in transaction (aborted)":
      return "failed-transaction"
    case "disabled":
      return "hidden"
    default:
      // Also a session that is still logging in, and the processes of the server that run no SQL.
      return "idle"
  }
}

/** The type of a hidden session is not told, but only a program has a database then. */
function originOf(type: Value | undefined, database: Value | undefined): SessionOrigin {
  if (type === "client backend" || (!type && database)) {
    return "client"
  }
  return type === "autovacuum worker" ? "server-task" : "server"
}

function wholeSeconds(seconds: Value | undefined): number | null {
  // The clock of the server can be set back.
  return seconds ? Math.max(0, Math.floor(Number(seconds))) : null
}

/** The server can repeat an id, and gives 0 for a transaction that was prepared. */
function idsIn(lockers: Value | undefined): number[] {
  const ids: number[] = []
  for (const text of (lockers ?? "").split(",")) {
    const id = Number(text)
    if (id !== 0 && !ids.includes(id)) {
      ids.push(id)
    }
  }
  return ids
}

/**
 * A number can be given to another session, and a session goes on to other statements: comparing the
 * times makes the server find nothing then.
 */
function stopSql({ id, startedAt, statementId }: ServerSession, how: SessionStop): string {
  const same = `WHERE pid = ${id} AND ${isAt("backend_start", startedAt)}`
  return how === "end"
    ? `SELECT pg_terminate_backend(pid) FROM pg_stat_activity\n${same}`
    : `SELECT pg_cancel_backend(pid) FROM pg_stat_activity\n${same}\n  AND ${isAt("query_start", statementId)} AND state = 'active'`
}

function isAt(column: string, time: string | null): string {
  return time === null ? `${column} IS NULL` : `${column} = '${time}'`
}

function effect({ origin, transactionSeconds }: ServerSession, how: SessionStop): string {
  if (origin === "server-task") {
    return "The server stops this task, and starts it again later."
  }
  if (how === "cancel") {
    return "The statement is undone. In a transaction, all of it fails, and its program has to roll it back."
  }
  return transactionSeconds === null
    ? "It has no open transaction, so nothing is undone. Its program can connect again."
    : "Its open transaction is rolled back and its locks are released. What it committed before stays. Its program can connect again."
}

async function stop(
  connection: Connection,
  session: ServerSession,
  how: SessionStop,
): Promise<boolean> {
  checkStop(connection, session, how)
  const results = await connection.query(stopSql(session, how))
  return results.at(-1)?.rows.at(0)?.at(0) === "t"
}

/** How PostgreSQL lists its sessions and stops them. */
export const postgresqlSessions: SessionRules = { list, stopSql, effect, stop }
