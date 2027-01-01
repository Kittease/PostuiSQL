// Runs the statements of a connection or of a transaction, one call at a time.
import {
  type Dialect,
  isCancelled,
  type Portal,
  type PortalOptions,
  RefusedError,
  type RequestOptions,
  type ResultSet,
  ServerError,
  type Value,
} from "../../../core/index.ts"
import type { Requests } from "../../../core/requests.ts"
import { Turns } from "../../../core/turns.ts"
import { type Statement, splitStatements } from "../../../sql/statements.ts"
import { ServerPortal } from "./portal.ts"
import { checkReadOnly } from "./read-only.ts"
import { emptyResult, toResultSet } from "./results.ts"
import { checkRules, type RunnerRules } from "./rules.ts"
import type { Session } from "./session.ts"
import { type Activity, type RowsForm, startStatement } from "./statement.ts"

/**
 * Runs statements as `Connection` and `Transaction` describe.
 *
 * Each one is sent alone, and the client never says that it can send several: if we split a text
 * wrongly, the server refuses it, and never runs a statement that was not checked. On a read-only
 * session, each one also runs in a transaction that cannot be left: see `xa.ts`.
 */
export class Runner {
  readonly #session: Session
  readonly #requests: Requests
  readonly #activity: Activity
  readonly #dialect: Dialect
  readonly #rules: RunnerRules
  readonly #turns = new Turns()
  #finished = false
  #failure: Error | null = null

  /** The runners of one session must not run at the same time. */
  constructor(
    session: Session,
    requests: Requests,
    activity: Activity,
    dialect: Dialect,
    rules: RunnerRules,
  ) {
    this.#session = session
    this.#requests = requests
    this.#activity = activity
    this.#dialect = dialect
    this.#rules = rules
  }

  /** The first error of a statement that ran. */
  get failure(): Error | null {
    return this.#failure
  }

  /** As `Connection.query` describes. */
  async query(sql: string, options: RequestOptions = {}): Promise<readonly ResultSet[]> {
    this.#checkUsable()
    const statements = this.#check(sql)
    if (statements.length === 0) {
      return [emptyResult]
    }
    return this.#inTurn(options, async () => {
      const results: ResultSet[] = []
      for (const statement of statements) {
        this.#activity.checkGoesOn()
        results.push(await this.#runOne(statement, [], "written"))
      }
      return results
    })
  }

  /** As `Connection.execute` describes. */
  async execute(
    sql: string,
    params: readonly Value[],
    options: RequestOptions = {},
  ): Promise<ResultSet> {
    this.#checkUsable()
    const statement = this.#single(sql)
    if (statement === null) {
      return emptyResult
    }
    return this.#inTurn(options, () => this.#runOne(statement, params, "exact"))
  }

  /** As `Connection.openPortal` describes. */
  async openPortal(
    sql: string,
    params: readonly Value[],
    { signal, timeoutMs, onNotice }: PortalOptions = {},
  ): Promise<Portal> {
    this.#checkUsable()
    const statement = this.#single(sql)
    const endTurn = await this.takeTurn(signal)
    const portal = new ServerPortal(
      this.#session,
      this.#activity,
      (options, work) =>
        this.request(options, () =>
          this.#track(async () => {
            await this.#held(work)
            this.#checkStillOpen()
          }),
        ),
      () => this.#requests.cancel(),
    )
    this.#activity.portal = portal
    const release = async () => {
      this.#activity.portal = null
      try {
        await this.#activity.guard?.settle()
      } catch {
        // The session is closed, and the next call opens another.
      }
      endTurn()
    }
    void portal.released.then(release)
    await portal.open(statement, params, { signal, timeoutMs }, onNotice)
    if (this.#finished) {
      // It was asked for before the end, which now waits for it.
      await portal.close()
    }
    return portal
  }

  /** Waits for the calls made before. Returns the function that lets the next one go. */
  async takeTurn(signal?: AbortSignal): Promise<() => void> {
    return this.#turns.take(signal)
  }

  /** Does `work`, one request that can be cancelled, during a turn. */
  async request<T>(options: RequestOptions, work: () => Promise<T>): Promise<T> {
    this.#activity.isStopping = false
    const { outcome, settled } = this.#requests.start(options, work)
    try {
      return await outcome
    } finally {
      await settled
    }
  }

  /** Refuses new calls, closes the open portal and waits for the calls that are running. */
  async finish(): Promise<void> {
    this.#finished = true
    try {
      await this.#activity.portal?.close()
    } catch (error) {
      this.#failure ??= error instanceof Error ? error : new Error(String(error))
    }
    await this.takeTurn()
  }

  /** Does `work` once the calls made before are over, within the limits of `options`. */
  async #inTurn<T>(options: RequestOptions, work: () => Promise<T>): Promise<T> {
    const endTurn = await this.takeTurn(options.signal)
    this.#activity.isStopping = false
    const { outcome, settled } = this.#requests.start(options, () => this.#track(work))
    void settled.then(endTurn)
    return outcome
  }

  /** Does `work`, and takes note of what its error did to the transaction. */
  async #track<T>(work: () => Promise<T>): Promise<T> {
    this.#checkGoesOn()
    try {
      return await work()
    } catch (error) {
      if (error instanceof ServerError) {
        this.#failure ??= error
        if (this.#session.channel.inTransaction) {
          // A deadlock undoes all of it, and the error does not say so.
          await this.#session.refreshState().catch(() => {
            // The connection is gone, which the next call tells.
          })
        }
      }
      throw error
    }
  }

  /**
   * Throws when a statement ended the transaction of ours, as a procedure can. It comes after each
   * statement: the server would write the next one at once.
   */
  #checkStillOpen(): void {
    if (this.#rules.inTransaction && !this.#session.channel.inTransaction) {
      const ended = new RefusedError(
        "The statement ended the transaction that it ran in, so what was written before it is kept. Run it on its own.",
      )
      this.#failure ??= ended
      throw ended
    }
  }

  async #runOne(
    statement: Statement,
    values: readonly Value[],
    form: RowsForm,
  ): Promise<ResultSet> {
    const { results, notices } = await this.#held(() =>
      startStatement(this.#session, this.#activity, statement, values, form),
    )
    await this.#activity.guard?.settle()
    this.#checkStillOpen()
    return toResultSet(statement, results, notices)
  }

  /**
   * Does `work` on behalf of a statement, and checks that a read-only session still is one after it.
   * An error ends the transaction of that statement. One that says that data may have changed takes
   * the place of the error of the statement.
   */
  async #held<T>(work: () => Promise<T>): Promise<T> {
    const { guard } = this.#activity
    let value: T
    try {
      value = await work()
      await guard?.checkHeld()
    } catch (error) {
      try {
        await guard?.settle()
      } catch (ending) {
        throw ending instanceof RefusedError ? ending : error
      }
      throw error
    }
    return value
  }

  #checkUsable(): void {
    if (this.#finished) {
      throw new RefusedError("This transaction is over. Start another one.")
    }
    this.#session.channel.checkOpen()
  }

  /**
   * Refuses what follows an error in a transaction of ours, as it will be undone. The server would
   * run it, and even keep it when the error ended the transaction.
   */
  #checkGoesOn(): void {
    if (this.#rules.inTransaction && this.#failure !== null) {
      throw new RefusedError(
        "A statement of this transaction failed, so nothing of it will be written. Start another one.",
      )
    }
  }

  /** The statements of `sql`. Throws when the rules do not let one of them through. */
  #check(sql: string): readonly Statement[] {
    const statements = splitStatements(sql, this.#dialect)
    for (const statement of statements) {
      checkRules(statement, this.#rules)
      if (this.#activity.guard !== null) {
        checkReadOnly(statement, this.#dialect)
      }
    }
    return statements
  }

  /** The only statement of `sql`, or null for none. */
  #single(sql: string): Statement | null {
    const statements = this.#check(sql)
    if (statements.length > 1) {
      throw new RefusedError(
        `This text has ${statements.length} statements, and only one can run here. Run them one by one.`,
      )
    }
    return statements[0] ?? null
  }
}

/** Sends `ROLLBACK` until it is done: a request to stop the statement before can stop it instead. */
export async function rollBack(session: Session): Promise<void> {
  for (;;) {
    try {
      await session.query("ROLLBACK")
      return
    } catch (error) {
      if (!isCancelled(error)) {
        throw error
      }
    }
  }
}
