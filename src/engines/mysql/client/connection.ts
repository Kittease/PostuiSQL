// A connection to MySQL or MariaDB, as every engine gives it: see `Connection` of `src/core`.
import {
  type Connection,
  type ConnectionTarget,
  type Dialect,
  type Portal,
  type PortalOptions,
  RefusedError,
  type RequestOptions,
  type ResultSet,
  type Route,
  Secret,
  type ServerInfo,
  type Transaction,
  type TransactionOptions,
  type TransactionState,
  type TypeDefinition,
  type Value,
} from "../../../core/index.ts"
import { LastingConnection, type SessionConnection } from "../../../core/lasting.ts"
import { maxTimeoutMs, Requests } from "../../../core/requests.ts"
import { readIdentity, sendKill } from "./cancel.ts"
import { Runner, rollBack } from "./runner.ts"
import { openSession, type Session } from "./session.ts"
import { Activity } from "./statement.ts"
import { proveReadOnly, ReadOnlyGuard } from "./xa.ts"

/** Options of `openConnection`. */
export interface ConnectOptions extends RequestOptions {
  /** How the server writes its SQL. Always given: with that of another, a risk would be missed. */
  readonly dialect: Dialect
  /** As in `SessionSettings`. Always given: nobody may forget to ask. */
  readonly allowCleartextPassword: boolean
  /** As in `SessionSettings`. */
  readonly isMariaDb?: boolean | undefined
  /** How long to wait for an open session: 10 seconds unless given, and 0 for no limit. */
  readonly timeoutMs?: number
  /** The name of the program in the list of sessions of the server: `postuisql` unless given. */
  readonly applicationName?: string | undefined
  /**
   * How long the server lets a statement run, 0 for no limit. Without it, the server keeps the limit
   * it has. It also works when we are gone, unlike the `timeoutMs` of a call. MySQL only has one for
   * the queries.
   */
  readonly statementTimeoutMs?: number | undefined
  /** As in `SessionOptions`. */
  readonly route?: Route | undefined
}

/**
 * Opens a connection, as `ConnectionService.connect` describes. It keeps the password in memory, to
 * stop a statement and to connect again with the same options.
 *
 * Rejects as `openSession` does, and with a `RefusedError` for a read-only target on a server that
 * cannot promise that nothing is written.
 */
export async function openConnection(
  target: ConnectionTarget,
  password: string | null,
  options: ConnectOptions,
): Promise<Connection> {
  const secret = password === null ? null : new Secret(password)
  const session = await connect(target, secret, options, options.signal)
  return new LastingConnection(
    session,
    (signal) => connect(target, secret, options, signal),
    options.route,
  )
}

/** Opens one session, which is ready for the statements of the user. */
async function connect(
  target: ConnectionTarget,
  password: Secret | null,
  options: ConnectOptions,
  signal: AbortSignal | undefined,
): Promise<SessionConnection> {
  const { allowCleartextPassword, applicationName, isMariaDb } = options
  const open = (settings: {
    readonly signal: AbortSignal | undefined
    readonly timeoutMs: number | undefined
    readonly encrypted: boolean | undefined
    readonly setUp: ((session: Session) => Promise<void>) | undefined
  }) =>
    openSession(target, password === null ? null : password.reveal(), {
      allowCleartextPassword,
      applicationName,
      signal: settings.signal,
      timeoutMs: settings.timeoutMs,
      encrypted: settings.encrypted,
      isMariaDb,
      route: options.route,
      setUp: settings.setUp,
    })
  let identity = ""
  const session = await open({
    signal,
    timeoutMs: options.timeoutMs,
    encrypted: undefined,
    setUp: async (opened) => {
      await setUpSession(opened, options.statementTimeoutMs)
      if (target.readOnly) {
        await proveReadOnly(opened, options.dialect)
      }
      identity = await readIdentity(opened)
    },
  })
  const { encrypted } = session.server
  return new ServerSession(session, options.dialect, identity, (helperSignal, timeoutMs) =>
    open({ signal: helperSignal, timeoutMs, encrypted, setUp: undefined }),
  )
}

/** The modes of a server that change how a text is cut into strings and names, or that bring them. */
const otherSyntax: ReadonlySet<string> = new Set([
  ...["ANSI_QUOTES", "NO_BACKSLASH_ESCAPES", "ANSI"],
  // Of MariaDB, with what other systems do.
  ...["DB2", "MAXDB", "MSSQL", "ORACLE", "POSTGRESQL"],
])

/** From 8.0.3, MySQL shows the counts of rows that it read up to a day before. */
const firstWithKeptCounts = 80_003

/**
 * Prepares a session for what the rest of the program relies on: the strings and the quoted names of
 * the dialect, the comparisons of text that the server uses by default, rather than those that the
 * login asks for, and the counts of rows of the moment for the catalog.
 */
async function setUpSession(
  session: Session,
  statementTimeoutMs: number | undefined,
): Promise<void> {
  const [result] = await session.query("SELECT @@SESSION.sql_mode")
  const modes = (result?.rows[0]?.[0] ?? "").split(",")
  const kept = modes.filter((mode) => /^\w+$/.test(mode) && !otherSyntax.has(mode))
  const settings = ["NAMES utf8mb4", `SESSION sql_mode = '${kept.join(",")}'`]
  if (!session.isMariaDb && session.server.versionNumber >= firstWithKeptCounts) {
    settings.push("SESSION information_schema_stats_expiry = 0")
  }
  if (statementTimeoutMs !== undefined) {
    const limit = statementTimeoutMs > 0 ? Math.min(Math.ceil(statementTimeoutMs), maxTimeoutMs) : 0
    settings.push(
      session.isMariaDb
        ? `SESSION max_statement_time = ${limit / 1000}`
        : `SESSION max_execution_time = ${limit}`,
    )
  }
  await session.query(`SET ${settings.join(", ")}`)
}

/** A connection over one session. */
class ServerSession implements SessionConnection {
  readonly #session: Session
  readonly #dialect: Dialect
  readonly #guard: ReadOnlyGuard | null
  readonly #activity: Activity
  readonly #requests: Requests
  readonly #runner: Runner
  /** The runner of the transaction of `transaction`, which tells its caller about a drop. */
  #inside: Runner | null = null
  #lostOwnTransaction = false

  /** @param open opens another session on the same server, to stop a statement of this one. */
  constructor(
    session: Session,
    dialect: Dialect,
    identity: string,
    open: (signal: AbortSignal, timeoutMs: number) => Promise<Session>,
  ) {
    this.#session = session
    this.#dialect = dialect
    this.#guard = session.target.readOnly ? new ReadOnlyGuard(session, dialect) : null
    this.#activity = new Activity(dialect, this.#guard)
    const { connectionId, channel } = session
    this.#requests = new Requests(() => {
      this.#activity.isStopping = true
      return sendKill({ connectionId, identity, gone: channel.gone }, open)
    })
    this.#runner = this.#runnerWith(false, false)
    void channel.gone.then(() => this.#activity.portal?.drop())
  }

  get target(): ConnectionTarget {
    return this.#session.target
  }

  get server(): ServerInfo {
    return this.#session.server
  }

  get sessionId(): number {
    return this.#session.connectionId
  }

  get warnings(): readonly string[] {
    return this.#session.warnings
  }

  /** None: the labels of an enum are in the type of its column. */
  get types(): readonly TypeDefinition[] {
    return []
  }

  /** An error breaks no transaction on these servers, but it does break those of `transaction`. */
  get transactionState(): TransactionState {
    const { inTransaction, implicit } = this.#session.channel
    if (!inTransaction || implicit) {
      return "idle"
    }
    return (this.#inside?.failure ?? null) === null ? "in-transaction" : "failed"
  }

  get closed(): boolean {
    return this.#session.channel.ended
  }

  get lostTransaction(): boolean {
    return this.#session.channel.droppedInTransaction && !this.#lostOwnTransaction
  }

  async query(sql: string, options?: RequestOptions): Promise<readonly ResultSet[]> {
    return this.#runner.query(sql, options)
  }

  async execute(
    sql: string,
    params: readonly Value[],
    options?: RequestOptions,
  ): Promise<ResultSet> {
    return this.#runner.execute(sql, params, options)
  }

  async openPortal(
    sql: string,
    params: readonly Value[],
    options?: PortalOptions,
  ): Promise<Portal> {
    return this.#runner.openPortal(sql, params, options)
  }

  async transaction<T>(
    run: (transaction: Transaction) => Promise<T>,
    options: TransactionOptions = {},
  ): Promise<T> {
    this.#session.channel.checkOpen()
    const endTurn = await this.#runner.takeTurn(options.signal)
    try {
      if (this.#session.channel.inTransaction) {
        throw new RefusedError(
          "A transaction is already open in this session. Commit it or roll it back, then try again.",
        )
      }
      return await this.#runTransaction(run, options.readOnly === true, options.signal)
    } finally {
      this.#lostOwnTransaction = this.#session.channel.ended
      this.#inside = null
      endTurn()
    }
  }

  async cancel(): Promise<void> {
    await this.#requests.cancel()
  }

  async close(): Promise<void> {
    await this.#session.close()
  }

  #runnerWith(inTransaction: boolean, readOnly: boolean): Runner {
    return new Runner(this.#session, this.#requests, this.#activity, this.#dialect, {
      inTransaction,
      readOnly,
    })
  }

  async #runTransaction<T>(
    run: (transaction: Transaction) => Promise<T>,
    readOnly: boolean,
    signal: AbortSignal | undefined,
  ): Promise<T> {
    const session = this.#session
    const guard = this.#guard
    const inside = this.#runnerWith(true, readOnly)
    this.#inside = inside
    let value: T
    try {
      const begin = readOnly ? "START TRANSACTION READ ONLY" : "START TRANSACTION"
      await this.#runner.request({ signal }, () =>
        guard === null ? session.query(begin).then(() => {}) : guard.open(),
      )
      try {
        value = await run(inside)
      } finally {
        await inside.finish()
      }
      // The server would commit what came before the error.
      if (inside.failure !== null) {
        throw inside.failure
      }
      await this.#runner.request({}, () =>
        guard === null ? session.query("COMMIT").then(() => {}) : guard.close(),
      )
    } catch (error) {
      await (guard === null ? rollBack(session) : guard.close()).catch(() => {
        // The connection is gone, and the transaction with it.
      })
      throw error
    }
    return value
  }
}
