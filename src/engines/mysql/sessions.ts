// The sessions of a server of MySQL or MariaDB, from its process list, and how one of them is stopped.
import {
  type Connection,
  checkStop,
  idsIn,
  inSessionOrder,
  type RequestOptions,
  ServerError,
  type ServerSession,
  type SessionList,
  type SessionOrigin,
  type SessionRules,
  type SessionState,
  type SessionStop,
  wholeSeconds,
} from "../../core/index.ts"

/**
 * How much a statement asks for, from the most to what every account may read: what needs `SELECT` on
 * `performance_schema`, the transactions of InnoDB, which need `PROCESS`, and the process list alone.
 */
export type Detail = "all" | "transactions" | "processes"

/** The first version of MySQL that has the process list in `performance_schema`. */
const firstWithProcesses = 80_022

/** The first one that has the locks there, and no more in `information_schema`. */
const firstWithLocks = 80_001

/** The session, or its statement, was over when the server was asked to stop it. */
const alreadyOver: ReadonlySet<string> = new Set(["1094", "1957"])

const withoutProcess =
  "Only the sessions of this account are shown, without their transactions. PROCESS shows all."

const withoutLocks =
  "Who holds a lock is hidden. SELECT on performance_schema.data_lock_waits shows it."

/**
 * The statement that lists the sessions of a process list, the one that asks included.
 *
 * - `trx_started` is in the time zone of the server, whatever the session has.
 * - MariaDB gives the number 0 to all the transactions that only read: when several have the same,
 *   nobody is named rather than a wrong one. A wait whose locks cannot be read gives 0, for nobody.
 * - The last column tells a statement from the next one of its session: its number for MariaDB, and the
 *   second when it started for MySQL, which has no better.
 *
 * @param locks the table of who waits for whom, or null when it is not to be read.
 */
export function sessionsSql(
  processes: string,
  detail: Detail,
  isMariaDb: boolean,
  locks: string | null,
): string {
  const isOfServer =
    "(p.user IN ('system user', 'event_scheduler') OR p.command = 'Daemon' OR p.command LIKE 'Binlog Dump%')"
  let program = "NULL"
  if (detail === "all") {
    program = `(SELECT MAX(attr_value) FROM performance_schema.session_connect_attrs
    WHERE processlist_id = p.id AND attr_name = 'program_name')`
  }
  let [afterAll, waits, open, lockers, transactions] = ["'idle'", "", "NULL", "NULL", ""]
  if (detail !== "processes") {
    afterAll = "IF(t.trx_id IS NULL, 'idle', 'in-transaction')"
    waits = "t.trx_state = 'LOCK WAIT' OR "
    open = `TIMESTAMPDIFF(SECOND, t.trx_started, CONVERT_TZ(NOW(), @@session.time_zone, 'SYSTEM'))`
    transactions = "\nLEFT JOIN information_schema.innodb_trx AS t ON t.trx_mysql_thread_id = p.id"
    let holders = "0"
    if (locks !== null) {
      const name = locks.startsWith("performance") ? "engine_transaction" : "trx"
      holders = `(
    SELECT GROUP_CONCAT(b.trx_mysql_thread_id) FROM ${locks} AS w
    JOIN information_schema.innodb_trx AS b ON b.trx_id = w.blocking_${name}_id
    WHERE w.requesting_${name}_id = t.trx_id
      AND (SELECT COUNT(*) FROM information_schema.innodb_trx AS o WHERE o.trx_id = b.trx_id) = 1)`
    }
    lockers = `CASE WHEN t.trx_state = 'LOCK WAIT' THEN ${holders} END`
  }
  return `SELECT p.id, p.id = CONNECTION_ID(), IF(${isOfServer}, 'server', 'client'), p.user, p.db,
  IF(${isOfServer}, COALESCE(NULLIF(p.state, ''), p.command, p.user), ${program}),
  IF(p.host LIKE '%:%', LEFT(p.host, CHAR_LENGTH(p.host) - LOCATE(':', REVERSE(p.host))), NULL),
  CASE WHEN p.info IS NULL THEN ${afterAll}
    WHEN ${waits}p.state LIKE 'Waiting for %lock' THEN 'waiting' ELSE 'running' END,
  p.time, ${open}, ${lockers}, p.info, ${isMariaDb ? "p.query_id" : "UNIX_TIMESTAMP() - p.time"}
FROM ${processes} AS p${transactions}`
}

/** Reads the sessions, with the most of `details` that the account may see. The last one always works. */
async function read(
  connection: Connection,
  isMariaDb: boolean,
  details: readonly Detail[],
  options: RequestOptions,
): Promise<SessionList> {
  const { versionNumber } = connection.server
  const isOld = isMariaDb || versionNumber < firstWithLocks
  const tables = ["information_schema.processlist"]
  if (!isMariaDb && versionNumber >= firstWithProcesses) {
    // It is empty, even of the session that asks, when `performance_schema` is off.
    tables.unshift("performance_schema.processlist")
  }
  const sessions: ServerSession[] = []
  let missing: string | null = null
  for (const detail of details) {
    let locks: string | null = null
    if (isOld) {
      locks = "information_schema.innodb_lock_waits"
    } else if (detail === "all") {
      locks = "performance_schema.data_lock_waits"
    }
    missing = detail === "processes" ? withoutProcess : null
    try {
      for (const table of tables) {
        const sql = sessionsSql(table, detail, isMariaDb, locks)
        const rows = (await connection.query(sql, options)).at(-1)?.rows ?? []
        for (const row of rows) {
          const [id, isOwn, origin, user, database, application, client, state, seconds] = row
          const [open, lockers, statement, statementId] = row.slice(9)
          if (isOwn === "1") {
            continue
          }
          if (locks === null && lockers === "0") {
            missing = withoutLocks
          }
          sessions.push({
            id: Number(id),
            startedAt: null,
            origin: origin as SessionOrigin,
            user: user ?? null,
            database: database ?? null,
            application: application ?? null,
            client: client ?? null,
            state: state as SessionState,
            stateSeconds: wholeSeconds(seconds),
            transactionSeconds: wholeSeconds(open),
            blockedBy: idsIn(lockers),
            statement: statement ?? null,
            statementId: statementId ?? null,
          })
        }
        if (rows.length > 0) {
          break
        }
      }
      break
    } catch (error) {
      const isRefused = error instanceof ServerError && error.problem === "permission"
      if (detail === "processes" || !isRefused) {
        throw error
      }
    }
  }
  return { sessions: inSessionOrder(sessions), missing }
}

function effect({ transactionSeconds }: ServerSession, how: SessionStop): string {
  if (how === "cancel") {
    return "The statement is undone, except in tables without transactions. A transaction that was open stays open, with its locks."
  }
  // The server does not tell it to everybody.
  const open = transactionSeconds === null ? "A transaction that is open" : "Its open transaction"
  return `${open} is rolled back, which can take as long as it took to write, and its locks are released. What it committed before stays, and so do the rows of tables without transactions. Its program can connect again.`
}

/** How MySQL lists its sessions and stops them, or MariaDB. */
export function createSessions(isMariaDb: boolean): SessionRules {
  const stopSql = ({ id, statementId }: ServerSession, how: SessionStop): string => {
    if (how === "end") {
      return `KILL CONNECTION ${id}`
    }
    return isMariaDb ? `KILL QUERY ID ${Number(statementId)}` : `KILL QUERY ${id}`
  }
  return {
    list: (connection, options) =>
      read(connection, isMariaDb, ["all", "transactions", "processes"], options),
    stopSql,
    effect,
    stop: async (connection, session, how) => {
      checkStop(connection, session, how)
      // MySQL cannot compare anything itself, and MariaDB accepts the number of a statement that is over.
      const { sessions } = await read(connection, isMariaDb, ["processes"], {})
      const now = sessions.find(({ id }) => id === session.id)
      if (now === undefined) {
        return false
      }
      // A pool of connections can lend a session to another account. The clock can change of second
      // while the server makes the list.
      const isStill =
        how === "end"
          ? now.user === session.user && now.client === session.client
          : now.statement === session.statement &&
            Math.abs(Number(now.statementId) - Number(session.statementId)) <= (isMariaDb ? 0 : 1)
      if (!isStill) {
        return false
      }
      try {
        await connection.query(stopSql(session, how))
        return true
      } catch (error) {
        if (error instanceof ServerError && alreadyOver.has(error.code)) {
          return false
        }
        throw error
      }
    },
  }
}
