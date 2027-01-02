import type {
  Connection,
  ConnectionTarget,
  Portal,
  PortalOptions,
  PortalPage,
  RequestOptions,
  ServerInfo,
  Transaction,
  TransactionOptions,
  TransactionState,
} from "../connection.ts"
import { ConnectionError, PgError, RefusedError } from "../errors.ts"
import type { Field, ResultSet, Row, Value } from "../result.ts"
import type { TypeDefinition } from "../type-definition.ts"
import type { FakeDatabase } from "./database.ts"
import { follow, Gate, orAborted } from "./gate.ts"
import { runSelect, unsupported } from "./select.ts"
import { splitStatements, type Token, tokenize } from "./tokens.ts"

const writes = new Set(
  "insert update delete merge truncate create alter drop grant revoke comment refresh".split(" "),
)

const transactionCommands = new Set(
  "abort begin commit end release rollback savepoint start".split(" "),
)

function result(command: string): ResultSet {
  return { fields: [], rows: [], command, rowCount: null, notices: [] }
}

function refuse(code: string, message: string, position: number | null = null): PgError {
  return new PgError({ severity: "ERROR", code, message, position })
}

/**
 * A connection to a `FakeDatabase`.
 *
 * Runs the statements `runSelect` understands, transaction commands, and those with an answer
 * from `FakeDatabase.respond`. `failNext` makes the next statement fail, and `pause` keeps
 * statements running until `resume` or `cancel`. `drop` loses the session, and the next call opens
 * another. `timeoutMs` is ignored. Writes fail when the target is read-only, but the statements
 * that would lift that are not refused.
 */
export class FakeConnection extends Gate implements Connection {
  readonly target: ConnectionTarget
  readonly server: ServerInfo = { version: "18.1", versionNumber: 180001, encrypted: false }
  /** Not the one of another connection to the same database. */
  sessionId: number
  /** A test can add some before the app reads them. */
  readonly warnings: string[] = []
  readonly database: FakeDatabase
  /** The text of every call that was sent, in order. */
  readonly statements: string[] = []
  /** The `maxRows` of every portal that was opened, in order. Null without one. */
  readonly portalLimits: (number | null)[] = []
  transactionState: TransactionState = "idle"
  /** How many times a call had to open the session again. */
  reconnections = 0
  closed = false
  private readOnlyTransaction = false
  /** Counts the sessions that ended: a call that began in one of them is lost. */
  private session = 0
  private dropped = false
  /** Whether the session dropped in a transaction, which the next call has to tell. */
  private lostTransaction = false
  private readonly line = new Line()
  private running: AbortController | null = null
  /** Whether `transaction` is running. */
  private inTransaction = false
  private portal: FakePortal | null = null

  constructor(database: FakeDatabase, target: ConnectionTarget) {
    super()
    this.database = database
    this.target = target
    this.sessionId = database.openSession()
  }

  /** The enums of the database. They have no array type. */
  get types(): readonly TypeDefinition[] {
    return this.database.enums.map(
      ({ oid, name, labels }): TypeDefinition => ({ kind: "enum", oid, name, arrayOid: 0, labels }),
    )
  }

  async query(sql: string, options: RequestOptions = {}): Promise<readonly ResultSet[]> {
    return this.inTurn(options.signal, () =>
      this.perform(sql, options.signal, () => {
        const statements = splitStatements(tokenize(sql))
        if (statements.length === 0) {
          return [result("")]
        }
        return statements.map((tokens) => this.run(sql, tokens, []))
      }),
    )
  }

  async execute(
    sql: string,
    params: readonly Value[],
    options: RequestOptions = {},
  ): Promise<ResultSet> {
    return this.inTurn(options.signal, () =>
      this.perform(sql, options.signal, () => this.runOne(sql, params)),
    )
  }

  async openPortal(
    sql: string,
    params: readonly Value[],
    options: PortalOptions = {},
  ): Promise<Portal> {
    const endTurn = await this.takeTurn(options.signal)
    this.portalLimits.push(options.maxRows ?? null)
    try {
      const answer = await this.perform(sql, options.signal, () => this.runOne(sql, params))
      tell(answer, options.onNotice)
      const portal = new FakePortal(this, answer, () => {
        this.portal = null
        endTurn()
      })
      this.portal = portal
      return portal
    } catch (error) {
      endTurn()
      throw error
    }
  }

  async transaction<T>(
    run: (transaction: Transaction) => Promise<T>,
    options: TransactionOptions = {},
  ): Promise<T> {
    const endTurn = await this.takeTurn(options.signal)
    try {
      if (this.transactionState !== "idle") {
        throw new RefusedError(
          "A transaction is already open in this session. Commit it or roll it back, then try again.",
        )
      }
      this.inTransaction = true
      return await this.runTransaction(run, options)
    } finally {
      this.inTransaction = false
      endTurn()
    }
  }

  async cancel(): Promise<void> {
    this.running?.abort()
  }

  async close(): Promise<void> {
    if (!this.closed) {
      this.closed = true
      this.end()
    }
  }

  /**
   * Behaves as if the server had closed the connection. What is running or waiting rejects, and the
   * next call connects again, unless it has to tell that a transaction was lost.
   */
  drop(): void {
    if (!this.closed && !this.dropped) {
      this.dropped = true
      this.lostTransaction =
        this.transactionState !== "idle" && this.running === null && !this.inTransaction
      this.end()
    }
  }

  /** Runs `work` when the calls made before are over. */
  async inTurn<T>(signal: AbortSignal | undefined, work: () => Promise<T>): Promise<T> {
    const endTurn = await this.takeTurn(signal)
    try {
      return await work()
    } finally {
      endTurn()
    }
  }

  /** Does `work` as a request to the server that can be delayed, cancelled and made to fail. */
  async perform<T>(sql: string | null, signal: AbortSignal | undefined, work: () => T): Promise<T> {
    const session = this.session
    this.checkSession(session)
    if (sql !== null) {
      this.statements.push(sql)
    }
    const controller = new AbortController()
    const unfollow = follow(controller, signal)
    this.running = controller
    try {
      await this.pass(controller.signal)
      return work()
    } catch (error) {
      this.checkSession(session)
      if (this.transactionState === "in-transaction") {
        this.transactionState = "failed"
      }
      throw error
    } finally {
      this.running = null
      unfollow()
    }
  }

  private async runTransaction<T>(
    run: (transaction: Transaction) => Promise<T>,
    options: TransactionOptions,
  ): Promise<T> {
    const session = this.session
    const send = (sql: string) =>
      this.perform(sql, undefined, () => this.run(sql, tokenize(sql), []))
    const inside = new FakeTransaction(this, (sql, params) => this.runOne(sql, params))
    let value: T
    try {
      await send(options.readOnly === true ? "BEGIN READ ONLY" : "BEGIN")
      try {
        value = await run(inside)
      } finally {
        await inside.finish()
      }
      this.checkSession(session)
      if (this.stateNow() === "failed") {
        throw inside.failure ?? refuse("25P02", "A statement of the transaction failed.")
      }
      await send("COMMIT")
    } catch (error) {
      if (session === this.session && !this.closed && this.stateNow() !== "idle") {
        this.statements.push("ROLLBACK")
        this.transactionState = "idle"
        this.readOnlyTransaction = false
      }
      throw error
    }
    return value
  }

  /** The type checker does not know that a call changes `transactionState`. */
  private stateNow(): TransactionState {
    return this.transactionState
  }

  private async takeTurn(signal: AbortSignal | undefined): Promise<() => void> {
    this.checkOpen()
    if (this.lostTransaction) {
      this.lostTransaction = false
      throw lostError(" The transaction that was open is rolled back.")
    }
    const session = this.session
    const endTurn = await this.line.take(signal)
    if (this.closed || session !== this.session) {
      endTurn()
      this.checkOpen()
      throw lostError()
    }
    if (this.dropped) {
      this.dropped = false
      this.reconnections += 1
      this.sessionId = this.database.openSession()
    }
    return endTurn
  }

  private end(): void {
    this.session += 1
    this.transactionState = "idle"
    this.readOnlyTransaction = false
    this.running?.abort()
    this.portal?.lose()
  }

  private checkOpen(): void {
    if (this.closed) {
      throw new ConnectionError("closed", "The connection is closed. Connect again.")
    }
  }

  /** Throws when the session a call began in is not the one that is open. */
  private checkSession(session: number): void {
    this.checkOpen()
    if (this.dropped || session !== this.session) {
      throw lostError()
    }
  }

  private runOne(sql: string, params: readonly Value[]): ResultSet {
    const statements = splitStatements(tokenize(sql))
    if (statements.length > 1) {
      throw refuse("42601", "cannot insert multiple commands into a prepared statement")
    }
    const tokens = statements[0]
    return tokens === undefined ? result("") : this.run(sql, tokens, params)
  }

  private run(sql: string, tokens: readonly Token[], params: readonly Value[]): ResultSet {
    const first = tokens[0] as Token
    const last = tokens[tokens.length - 1] as Token
    const text = sql.slice(first.start, last.end)
    const word = first.kind === "word" ? first.text : ""

    if (word === "rollback" || word === "abort" || word === "commit" || word === "end") {
      const broken = this.transactionState === "failed"
      this.transactionState = "idle"
      this.readOnlyTransaction = false
      return result(broken || word === "rollback" || word === "abort" ? "ROLLBACK" : "COMMIT")
    }
    if (this.transactionState === "failed") {
      throw refuse(
        "25P02",
        "current transaction is aborted, commands ignored until end of transaction block",
      )
    }
    const failure = this.database.failureFor(text)
    if (failure !== null) {
      throw failure
    }
    if (word === "begin" || word === "start") {
      this.transactionState = "in-transaction"
      this.readOnlyTransaction = tokens.some(
        (token, index) => token.text === "read" && tokens[index + 1]?.text === "only",
      )
      return result(word === "begin" ? "BEGIN" : "START TRANSACTION")
    }
    if (writes.has(word) && (this.target.readOnly || this.readOnlyTransaction)) {
      const message = `cannot execute ${word.toUpperCase()} in a read-only transaction`
      throw refuse("25006", message)
    }
    const answer = this.database.answerFor(text)
    if (answer !== null) {
      return answer
    }
    if (word === "set" || word === "reset") {
      return result(word.toUpperCase())
    }
    if (word === "select" || word === "table") {
      return runSelect(this.database, sql, tokens, params)
    }
    if (writes.has(word) || word === "with" || word === "values" || word === "explain") {
      throw unsupported(first.start + 1)
    }
    const written = sql.slice(first.start, first.end)
    throw refuse("42601", `syntax error at or near "${written}"`, first.start + 1)
  }
}

/** Callers that wait for each other, in the order they came. */
class Line {
  /** Settles when the last one is over. */
  private last: Promise<void> = Promise.resolve()

  /** Waits for the callers in front, then returns the function that lets the next one go. */
  async take(signal?: AbortSignal): Promise<() => void> {
    const previous = this.last
    let endTurn = () => {}
    this.last = new Promise<void>((resolve) => {
      endTurn = resolve
    })
    try {
      await orAborted(previous, signal)
    } catch (error) {
      // Leaves the line, but those behind still have to wait for those in front.
      previous.then(endTurn)
      throw error
    }
    return endTurn
  }
}

function lostError(more = ""): ConnectionError {
  return new ConnectionError("lost", `The connection to the server was lost.${more} Try again.`)
}

/** What `FakeConnection.transaction` gives to its callback. */
class FakeTransaction implements Transaction {
  failure: Error | null = null
  private readonly connection: FakeConnection
  private readonly runOne: (sql: string, params: readonly Value[]) => ResultSet
  private readonly line = new Line()
  private portal: FakePortal | null = null
  private finished = false

  constructor(
    connection: FakeConnection,
    runOne: (sql: string, params: readonly Value[]) => ResultSet,
  ) {
    this.connection = connection
    this.runOne = runOne
  }

  async query(sql: string, options: RequestOptions = {}): Promise<readonly ResultSet[]> {
    const texts = splitStatements(tokenize(sql)).map((tokens) => textOf(sql, tokens))
    return this.inTurn(sql, options, () =>
      (texts.length === 0 ? [""] : texts).map((text) => this.runOne(text, [])),
    )
  }

  async execute(
    sql: string,
    params: readonly Value[],
    options: RequestOptions = {},
  ): Promise<ResultSet> {
    return this.inTurn(sql, options, () => this.runOne(sql, params))
  }

  async openPortal(
    sql: string,
    params: readonly Value[],
    options: PortalOptions = {},
  ): Promise<Portal> {
    this.check(sql)
    const endTurn = await this.line.take(options.signal)
    this.connection.portalLimits.push(options.maxRows ?? null)
    try {
      const answer = await this.perform(sql, options.signal, () => this.runOne(sql, params))
      tell(answer, options.onNotice)
      const portal = new FakePortal(this.connection, answer, () => {
        this.portal = null
        endTurn()
      })
      this.portal = portal
      if (this.finished) {
        await portal.close()
      }
      return portal
    } catch (error) {
      endTurn()
      throw error
    }
  }

  /** Refuses new calls, closes the open portal and waits for the calls that are running. */
  async finish(): Promise<void> {
    this.finished = true
    await this.portal?.close()
    await this.line.take()
  }

  private async inTurn<T>(sql: string, options: RequestOptions, work: () => T): Promise<T> {
    this.check(sql)
    const endTurn = await this.line.take(options.signal)
    try {
      return await this.perform(sql, options.signal, work)
    } finally {
      endTurn()
    }
  }

  private async perform<T>(
    sql: string,
    signal: AbortSignal | undefined,
    work: () => T,
  ): Promise<T> {
    try {
      return await this.connection.perform(sql, signal, work)
    } catch (error) {
      this.failure ??= error instanceof Error ? error : new Error(String(error))
      throw error
    }
  }

  private check(sql: string): void {
    if (this.finished) {
      throw new RefusedError("This transaction is over. Start another one.")
    }
    for (const tokens of splitStatements(tokenize(sql))) {
      const word = tokens[0]?.text ?? ""
      if (transactionCommands.has(word)) {
        throw new RefusedError(
          `${word.toUpperCase()} is refused here: these statements already run in one transaction, which ends by itself. Remove it to run the rest.`,
        )
      }
    }
  }
}

/** One statement of `sql`, without what is around it. */
function textOf(sql: string, tokens: readonly Token[]): string {
  return sql.slice(tokens[0]?.start ?? 0, tokens[tokens.length - 1]?.end ?? 0)
}

function tell({ notices }: ResultSet, onNotice: PortalOptions["onNotice"]): void {
  for (const notice of notices) {
    onNotice?.(notice)
  }
}

/** The rows of a statement, given out in pages. */
class FakePortal implements Portal {
  readonly fields: readonly Field[]
  command: string | null = null
  private readonly tag: string
  private readonly connection: FakeConnection
  private rows: readonly Row[]
  private release: (() => void) | null
  private lost = false

  constructor(
    connection: FakeConnection,
    { fields, rows, command }: ResultSet,
    release: () => void,
  ) {
    this.connection = connection
    this.fields = fields
    this.rows = rows
    this.tag = command
    this.release = release
    if (fields.length === 0) {
      // Like the server, it has already run.
      this.command = command
    }
  }

  async fetch(limit: number, options: RequestOptions = {}): Promise<PortalPage> {
    if (this.lost && !this.connection.closed) {
      throw lostError()
    }
    if (this.release === null && !this.connection.closed) {
      return { rows: [], done: true }
    }
    try {
      return await this.connection.perform(null, options.signal, () => {
        const rows = this.rows.slice(0, limit)
        this.rows = this.rows.slice(limit)
        const done = this.rows.length === 0
        if (done) {
          this.command = this.tag
          this.finish()
        }
        return { rows, done }
      })
    } catch (error) {
      this.finish()
      throw error
    }
  }

  async close(): Promise<void> {
    this.finish()
  }

  /** The session it reads from is gone. */
  lose(): void {
    this.lost = true
    this.finish()
  }

  private finish(): void {
    const release = this.release
    this.release = null
    this.rows = []
    release?.()
  }
}
