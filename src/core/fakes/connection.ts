import type {
  Connection,
  ConnectionTarget,
  Portal,
  PortalPage,
  RequestOptions,
  ServerInfo,
  TransactionState,
} from "../connection.ts"
import { ConnectionError, type ConnectionProblem, PgError } from "../errors.ts"
import type { Field, ResultSet, Row, Value } from "../result.ts"
import type { TypeDefinition } from "../type-definition.ts"
import type { FakeDatabase } from "./database.ts"
import { follow, Gate, orAborted } from "./gate.ts"
import { runSelect, unsupported } from "./select.ts"
import { splitStatements, type Token, tokenize } from "./tokens.ts"

const writes = new Set(
  "insert update delete merge truncate create alter drop grant revoke comment refresh".split(" "),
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
 * statements running until `resume` or `cancel`. `timeoutMs` is ignored.
 */
export class FakeConnection extends Gate implements Connection {
  readonly target: ConnectionTarget
  readonly server: ServerInfo = { version: "18.1", versionNumber: 180001, encrypted: false }
  /** A test can add some before the app reads them. */
  readonly warnings: string[] = []
  readonly database: FakeDatabase
  /** The text of every call that was sent, in order. */
  readonly statements: string[] = []
  transactionState: TransactionState = "idle"
  private readOnlyTransaction = false
  private problem: ConnectionProblem | null = null
  /** Settles when the last call in line is over. */
  private line: Promise<void> = Promise.resolve()
  private running: AbortController | null = null
  private portal: FakePortal | null = null

  constructor(database: FakeDatabase, target: ConnectionTarget) {
    super()
    this.database = database
    this.target = target
  }

  /** The enums of the database. They have no array type. */
  get types(): readonly TypeDefinition[] {
    return this.database.enums.map(
      ({ oid, name, labels }): TypeDefinition => ({ kind: "enum", oid, name, arrayOid: 0, labels }),
    )
  }

  get closed(): boolean {
    return this.problem !== null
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
    options: RequestOptions = {},
  ): Promise<Portal> {
    const endTurn = await this.takeTurn(options.signal)
    try {
      const { fields, rows } = await this.perform(sql, options.signal, () =>
        this.runOne(sql, params),
      )
      const portal = new FakePortal(this, fields, rows, () => {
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

  async cancel(): Promise<void> {
    this.running?.abort()
  }

  async close(): Promise<void> {
    this.end("closed")
  }

  /** Behaves as if the server had closed the connection. */
  drop(): void {
    this.end("lost")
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
    this.checkOpen()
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
      this.checkOpen()
      if (this.transactionState === "in-transaction") {
        this.transactionState = "failed"
      }
      throw error
    } finally {
      this.running = null
      unfollow()
    }
  }

  private async takeTurn(signal: AbortSignal | undefined): Promise<() => void> {
    this.checkOpen()
    const previous = this.line
    let endTurn = () => {}
    this.line = new Promise<void>((resolve) => {
      endTurn = resolve
    })
    try {
      await orAborted(previous, signal)
    } catch (error) {
      // Leaves the line, but those behind still have to wait for those in front.
      previous.then(endTurn)
      throw error
    }
    if (this.closed) {
      endTurn()
      this.checkOpen()
    }
    return endTurn
  }

  private end(problem: ConnectionProblem): void {
    if (this.problem !== null) {
      return
    }
    this.problem = problem
    this.transactionState = "idle"
    this.running?.abort()
    this.portal?.close()
  }

  private checkOpen(): void {
    if (this.problem === "lost") {
      throw new ConnectionError("lost", "The server closed the connection. Connect again.")
    }
    if (this.problem !== null) {
      throw new ConnectionError("closed", "The connection is closed. Connect again.")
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

/** The rows of a statement, given out in pages. */
class FakePortal implements Portal {
  readonly fields: readonly Field[]
  private readonly connection: FakeConnection
  private rows: readonly Row[]
  private release: (() => void) | null

  constructor(
    connection: FakeConnection,
    fields: readonly Field[],
    rows: readonly Row[],
    release: () => void,
  ) {
    this.connection = connection
    this.fields = fields
    this.rows = rows
    this.release = release
  }

  async fetch(limit: number, options: RequestOptions = {}): Promise<PortalPage> {
    if (this.release === null && !this.connection.closed) {
      return { rows: [], done: true }
    }
    try {
      return await this.connection.perform(null, options.signal, () => {
        const rows = this.rows.slice(0, limit)
        this.rows = this.rows.slice(limit)
        const done = this.rows.length === 0
        if (done) {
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

  private finish(): void {
    const release = this.release
    this.release = null
    this.rows = []
    release?.()
  }
}
