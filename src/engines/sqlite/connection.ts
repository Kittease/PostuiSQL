// A connection to a SQLite file. The file is open in another process, which is ended to stop a
// statement: the file is then opened again at once.
import { statSync } from "node:fs"
import type {
  Connection,
  ConnectionTarget,
  Portal,
  PortalOptions,
  RequestOptions,
  ServerInfo,
  Transaction,
  TransactionOptions,
  TransactionState,
} from "../../core/connection.ts"
import { ConnectionError, RefusedError, type ServerError } from "../../core/errors.ts"
import type { ResultSet, Row, Value } from "../../core/result.ts"
import { orAborted, Turns } from "../../core/turns.ts"
import type { TypeDefinition } from "../../core/type-definition.ts"
import type { FileOptions, ListedOutcome, ListedStatement, Shape } from "./database-file.ts"
import { statementError } from "./errors.ts"
import { Numbers } from "./numbers.ts"
import { Runner, resultOf, type Turn } from "./runner.ts"
import { openSession, type Session } from "./session.ts"

/** How long closing waits for the file to be opened again, when a statement was just stopped. */
const closeLimitMs = 2000

/** What a list of statements did: all of it, or nothing. */
export type ListResult =
  | { readonly ok: true; readonly results: readonly ResultSet[] }
  | {
      readonly ok: false
      /** The statement that undid the list, from 0. Null when it is none, as for `COMMIT`. */
      readonly failedAt: number | null
      /** What SQLite said. Null for a statement that gave or changed another count of rows. */
      readonly error: ServerError | null
      /** How many rows that statement gave or changed, when it worked. */
      readonly rowCount: number | null
    }

/** The path of the file of a target: SQLite has no host, and a file is a database. */
export function fileOf({ database }: ConnectionTarget): string {
  return database
}

/** 3053004 for `3.53.4`, as SQLite numbers its versions. */
function versionNumber(version: string): number {
  const [major = 0, minor = 0, patch = 0] = version.split(".").map(Number)
  return major * 1_000_000 + minor * 1000 + patch
}

function closedError(): ConnectionError {
  return new ConnectionError("closed", "The connection is closed. Connect again.")
}

/** Opens the file of a target. Rejects as `openSession` does. */
export async function openConnection(
  target: ConnectionTarget,
  lockTimeoutMs: number,
  options: RequestOptions,
): Promise<SqliteConnection> {
  const file = { file: fileOf(target), readOnly: target.readOnly, lockTimeoutMs }
  const session = await openSession(file, options)
  return new SqliteConnection(target, file, session, options.timeoutMs)
}

/** A `Connection` to a SQLite file, which also runs lists of statements. */
export class SqliteConnection implements Connection {
  readonly target: ConnectionTarget
  readonly server: ServerInfo
  /** The numbers of its tables, columns and types, for the catalog. */
  readonly numbers = new Numbers()
  readonly #file: FileOptions
  readonly #openTimeoutMs: number | undefined
  readonly #turns = new Turns()
  readonly #runner: Runner
  #session: Session
  /** The file that is being opened again, which every call waits for. */
  #opening: Promise<void> | null = null
  #abort = new AbortController()
  /** How many calls wait for it. */
  #waiting = 0
  /** Whether the end of the session was dealt with. */
  #isNoticed = false
  /** What was lost with the last session that ended, until the next one has something to lose. */
  #losses: string | null = null
  #closing: Promise<void> | null = null

  constructor(
    target: ConnectionTarget,
    file: FileOptions,
    session: Session,
    openTimeoutMs: number | undefined,
  ) {
    this.target = target
    this.#file = file
    this.#session = session
    this.#openTimeoutMs = openTimeoutMs
    const { version } = session
    this.server = { version, versionNumber: versionNumber(version), encrypted: false }
    this.#runner = new Runner(this.numbers, (signal) => this.#take(signal), {
      inside: false,
      reading: false,
    })
  }

  get warnings(): readonly string[] {
    return this.#losses === null ? [] : [this.#losses]
  }

  /** The types that the columns read so far declare. */
  get types(): readonly TypeDefinition[] {
    return this.numbers.types
  }

  get transactionState(): TransactionState {
    return this.#session.inTransaction && !this.#session.ended ? "in-transaction" : "idle"
  }

  get closed(): boolean {
    return this.#closing !== null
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

  /**
   * Runs statements in one transaction, with one exchange for all of them. They are undone when one
   * fails or does not give or change the rows it must, which the result says. Rejects with a
   * `RefusedError` when a transaction is already open, or for a statement that would end this one.
   */
  async executeAll(
    statements: readonly ListedStatement[],
    options: RequestOptions = {},
  ): Promise<ListResult> {
    const { session, end } = await this.#take(options.signal)
    try {
      refuseNested(session)
      return await session.within(options, async (): Promise<ListResult> => {
        const { list, page } = await session.runList(statements)
        const { shapes, outcomes, failedAt, failure, rowCount } = list
        if (outcomes.length < statements.length || failure !== null) {
          const error = failure === null ? null : statementError(failure, this.#file.lockTimeoutMs)
          if (error instanceof RefusedError) {
            throw error
          }
          return { ok: false, failedAt, error: error as ServerError | null, rowCount }
        }
        const rows = await session.allRows(page)
        return { ok: true, results: this.#split(shapes, outcomes, rows) }
      })
    } finally {
      end()
    }
  }

  async transaction<T>(
    run: (transaction: Transaction) => Promise<T>,
    options: TransactionOptions = {},
  ): Promise<T> {
    const { session, end } = await this.#take(options.signal)
    try {
      refuseNested(session)
      session.isOurTransaction = true
      const reading = options.readOnly === true && !this.target.readOnly
      return await this.#runTransaction(session, run, reading, options.signal)
    } finally {
      end()
      session.isOurTransaction = false
    }
  }

  async cancel(): Promise<void> {
    if (this.#opening !== null && this.#waiting > 0) {
      this.#abort.abort()
      return
    }
    await this.#session.cancel()
  }

  async close(): Promise<void> {
    this.#closing ??= this.#close()
    await this.#closing
  }

  /** The results of a list, whose rows come one statement after the other. */
  #split(
    shapes: readonly Shape[],
    outcomes: readonly ListedOutcome[],
    rows: readonly Row[],
  ): readonly ResultSet[] {
    let from = 0
    return outcomes.map(({ shape, rowCount }) => {
      const { columns, command } = shapes[shape] ?? { columns: [], command: "" }
      const count = columns.length === 0 ? 0 : (rowCount ?? 0)
      const own = rows.slice(from, from + count)
      from += count
      return resultOf(this.numbers, { columns, command, rowCount }, own)
    })
  }

  async #runTransaction<T>(
    session: Session,
    run: (transaction: Transaction) => Promise<T>,
    reading: boolean,
    signal: AbortSignal | undefined,
  ): Promise<T> {
    const send = (sql: string, options: RequestOptions) =>
      session.within(options, () =>
        session.run(sql, [], { from: 0, only: true, inside: false, reading }),
      )
    const inside = new SessionTransaction(session, this.numbers, reading)
    let value: T
    try {
      await send("BEGIN", { signal })
      try {
        value = await run(inside)
      } finally {
        await inside.finish()
      }
      if (inside.failure !== null) {
        throw inside.failure
      }
      await send("COMMIT", {})
    } catch (error) {
      // SQLite undoes some errors by itself, and the end of a session undoes everything.
      if (session.inTransaction && !session.ended) {
        await send("ROLLBACK", {}).catch(() => {})
      }
      throw error
    }
    return value
  }

  /** Waits for the calls made before, and for the file to be open. */
  async #take(signal: AbortSignal | undefined): Promise<Turn> {
    this.#checkOpen()
    const endTurn = await this.#turns.take(signal)
    try {
      const session = await this.#live(signal)
      return {
        session,
        end: () => {
          this.#noticeEnd()
          endTurn()
        },
      }
    } catch (error) {
      endTurn()
      throw error
    }
  }

  async #live(signal: AbortSignal | undefined): Promise<Session> {
    this.#checkOpen()
    if (this.#session.ended) {
      // It stopped by itself between two calls. To go on would run the rest outside of a transaction.
      const wasLost = !this.#isNoticed && this.#session.inTransaction
      this.#noticeEnd()
      if (wasLost) {
        const [loss = ""] = this.#session.losses
        throw new ConnectionError("lost", `The process that reads the file stopped. ${loss}`)
      }
      this.#opening ??= this.#reopen()
      this.#waiting++
      try {
        await orAborted(this.#opening, signal)
      } finally {
        this.#waiting--
      }
      this.#checkOpen()
    }
    return this.#session
  }

  /**
   * Once a session ended, says what is gone and opens the file again. At once: a change that was
   * stopped can be half written in the file, and only a connection that can write undoes it.
   */
  #noticeEnd(): void {
    const { ended, losses } = this.#session
    if (!ended && losses.length > 0) {
      // The interface only shows a warning that was not there before: the same loss can come again.
      this.#losses = null
    }
    if (!ended || this.#isNoticed || this.closed) {
      return
    }
    this.#isNoticed = true
    if (losses.length > 0) {
      this.#losses = [
        "A statement of SQLite only stops when its session ends, so the file was opened again.",
        ...losses,
      ].join(" ")
    }
    this.#opening = this.#reopen()
    // The next call tries again, and tells why it cannot.
    this.#opening.catch(() => {})
  }

  async #reopen(): Promise<void> {
    this.#abort = new AbortController()
    try {
      this.#session = await openSession(this.#file, {
        signal: this.#abort.signal,
        timeoutMs: this.#openTimeoutMs,
      })
      this.#isNoticed = false
    } finally {
      this.#opening = null
    }
  }

  async #close(): Promise<void> {
    if (this.#opening !== null) {
      const timer = setTimeout(() => this.#abort.abort(), closeLimitMs)
      await this.#opening.catch(() => {})
      clearTimeout(timer)
    }
    const wasBusy = await this.#session.close(closedError())
    if (wasBusy && !this.target.readOnly && this.#hasJournal()) {
      // Otherwise a profile that only reads could not open the file any more.
      try {
        const session = await openSession(this.#file, { timeoutMs: closeLimitMs })
        await session.close(closedError())
      } catch {
        // The next program that writes undoes it.
      }
    }
  }

  /** Whether the file has a journal beside it: a statement was stopped while it wrote. */
  #hasJournal(): boolean {
    try {
      return statSync(`${this.#file.file}-journal`).size > 0
    } catch {
      return false
    }
  }

  #checkOpen(): void {
    if (this.closed) {
      throw closedError()
    }
  }
}

function refuseNested(session: Session): void {
  if (session.inTransaction) {
    throw new RefusedError(
      "A transaction is already open in this session. Commit it or roll it back, then try again.",
    )
  }
}

/** The transaction that `Connection.transaction` gives. */
class SessionTransaction implements Transaction {
  readonly #session: Session
  readonly #turns = new Turns()
  readonly #runner: Runner
  #finished = false

  constructor(session: Session, numbers: Numbers, reading: boolean) {
    this.#session = session
    this.#runner = new Runner(numbers, (signal) => this.#take(signal), { inside: true, reading })
  }

  get failure(): ServerError | null {
    return this.#runner.failure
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

  /** Refuses new calls, closes the open portal and waits for the calls that are running. */
  async finish(): Promise<void> {
    this.#finished = true
    await this.#runner.finish()
    const endTurn = await this.#turns.take()
    endTurn()
  }

  async #take(signal: AbortSignal | undefined): Promise<Turn> {
    if (this.#finished) {
      throw new RefusedError("This transaction is over. Start another one.")
    }
    const endTurn = await this.#turns.take(signal)
    if (!this.#session.inTransaction && !this.#session.ended) {
      endTurn()
      // `INSERT OR ROLLBACK` and a full disk do that. The rest must not be written without it.
      throw (
        this.failure ??
        new RefusedError("SQLite ended this transaction. Nothing more can run in it.")
      )
    }
    return { session: this.#session, end: endTurn }
  }
}
