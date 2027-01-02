import type {
  CopyOptions,
  CopyOut,
  CopyOutOptions,
  Portal,
  PortalOptions,
  RequestOptions,
  Transaction,
} from "../core/connection.ts"
import { isCancelled, PgError, RefusedError } from "../core/errors.ts"
import type { Requests } from "../core/requests.ts"
import type { ResultSet, Value } from "../core/result.ts"
import { Turns } from "../core/turns.ts"
import { postgresqlDialect } from "../engines/postgresql/dialect.ts"
import { type Statement, splitStatements } from "../sql/statements.ts"
import type { Channel } from "./channel.ts"
import { checkRoute } from "./copy.ts"
import { type CopyPieces, CopySender, piecesOf } from "./copy-in.ts"
import { ServerCopyOut } from "./copy-out.ts"
import { ServerPortal } from "./portal.ts"
import { encodeCopyFail, encodeQuery } from "./protocol/encode.ts"
import { beginReadOnly, checkReadOnly } from "./read-only.ts"
import { copyRefusal, movedBy, ResultCollector } from "./results.ts"
import { executeStatement } from "./statement.ts"
import type { CodecRegistry } from "./types/index.ts"

/** Runs statements with the simple protocol, as `Connection.query` describes. */
export async function runQuery(channel: Channel, sql: string): Promise<readonly ResultSet[]> {
  const results = new ResultCollector()
  await channel.exchange(encodeQuery(sql), (message) => {
    results.add(message)
    if (message.type === "copyInResponse") {
      channel.write(encodeCopyFail(copyRefusal))
    }
    return message.type === "readyForQuery"
  })
  return results.finish()
}

/**
 * The runner of a transaction, for what only PostgreSQL does. A call through `Transaction`, where
 * `copyIn` is optional, weighs several times as much in the executable.
 */
export function runnerOf(transaction: Transaction): Runner {
  if (!(transaction instanceof Runner)) {
    throw new Error("This transaction is not one of PostgreSQL.")
  }
  return transaction
}

/** What a runner lets through. */
export interface RunnerRules {
  /** Whether every statement must run in a transaction that can only read. */
  readonly readOnly: boolean
  /** Whether it runs inside `Connection.transaction`, whose end belongs to us. */
  readonly inTransaction: boolean
}

/** One statement for the extended protocol. */
interface Single {
  readonly sql: string
  /** Whether it needs a transaction around it that can only read. */
  readonly guarded: boolean
}

/** How to open and close what stays open between two calls. */
interface Lasting {
  readonly open: (options: RequestOptions) => Promise<void>
  readonly close: () => Promise<void>
}

/**
 * Runs the statements of a connection or of a transaction, one call at a time.
 *
 * The setting a read-only session starts with is not enough: `set_config` and `DO` can change it,
 * and a `DO` that commits is then in a transaction that can write. So with `readOnly`:
 *
 * - Outside of a transaction block, statements run inside `BEGIN READ ONLY`, which the server lets
 *   nobody leave nor turn into one that writes once a query has run.
 * - The transactions of the user are opened with `READ ONLY`.
 * - Each statement is sent alone with the extended protocol, which takes only one. If we split a
 *   text wrongly, the server refuses it, and never runs a statement that was not checked.
 */
export class Runner {
  readonly #channel: Channel
  readonly #requests: Requests
  readonly #types: CodecRegistry
  readonly #rules: RunnerRules
  readonly #turns = new Turns()
  /** Closes the portal or the copy that keeps the turn, if any. */
  #closeOpen: (() => Promise<void>) | null = null
  #finished = false
  #failure: PgError | null = null

  /** The runners of one channel must not run at the same time. */
  constructor(channel: Channel, requests: Requests, types: CodecRegistry, rules: RunnerRules) {
    this.#channel = channel
    this.#requests = requests
    this.#types = types
    this.#rules = rules
  }

  /** The first error of the server, except those of the pages of a portal. */
  get failure(): PgError | null {
    return this.#failure
  }

  /** As `Connection.query` describes. */
  async query(sql: string, options: RequestOptions = {}): Promise<readonly ResultSet[]> {
    this.#checkUsable()
    const statements = this.#check(sql)
    return this.#inTurn(options, () =>
      this.#rules.readOnly ? this.#queryReadOnly(sql, statements) : runQuery(this.#channel, sql),
    )
  }

  /** As `Connection.execute` describes. */
  async execute(
    sql: string,
    params: readonly Value[],
    options: RequestOptions = {},
  ): Promise<ResultSet> {
    this.#checkUsable()
    const single = this.#single(sql)
    return this.#inTurn(options, () =>
      this.#guard(single.guarded, () =>
        executeStatement(this.#channel, single.sql, params, this.#types),
      ),
    )
  }

  /** As `Connection.openPortal` describes. */
  async openPortal(
    sql: string,
    params: readonly Value[],
    { signal, timeoutMs, onNotice }: PortalOptions = {},
  ): Promise<Portal> {
    this.#checkUsable()
    const single = this.#single(sql)
    const portal = new ServerPortal(
      this.#channel,
      this.#requests,
      single.sql,
      params,
      this.#types,
      onNotice,
    )
    await this.#openLasting(single.guarded, { signal, timeoutMs }, portal.released, {
      open: (options) => portal.open(options),
      close: () => portal.close(),
    })
    return portal
  }

  /** As `Connection.copyOut` describes. */
  async copyOut(
    sql: string,
    { signal, timeoutMs, onNotice, describe }: CopyOutOptions = {},
  ): Promise<CopyOut> {
    this.#checkUsable()
    checkRoute(sql, "to-client")
    const single = this.#single(sql)
    const copy = new ServerCopyOut(this.#channel, this.#requests, single.sql, describe, onNotice)
    await this.#openLasting(single.guarded, { signal, timeoutMs }, copy.released, {
      open: (options) => copy.open(options),
      close: () => copy.close(),
    })
    return copy
  }

  /** As `Connection.copyIn` describes. */
  async copyIn(
    sql: string,
    data: AsyncIterable<Buffer>,
    options: CopyOptions = {},
  ): Promise<number> {
    return this.copyPieces(sql, piecesOf(data), options)
  }

  /**
   * As `copyIn`, for data that is asked for piece by piece. An async sequence weighs several times
   * as much in the executable.
   */
  async copyPieces(
    sql: string,
    pieces: CopyPieces,
    { signal, timeoutMs, onNotice }: CopyOptions,
  ): Promise<number> {
    this.#checkUsable()
    checkRoute(sql, "from-client")
    const single = this.#single(sql)
    const copy = new CopySender(this.#channel, single.sql, pieces, onNotice)
    const { rowCount } = await this.#inTurn(
      { signal, timeoutMs },
      () => this.#guard(single.guarded, () => copy.run()),
      () => copy.stop(),
    )
    return rowCount ?? 0
  }

  /** Waits for the calls made before. Returns the function that lets the next one go. */
  async takeTurn(signal?: AbortSignal): Promise<() => void> {
    return this.#turns.take(signal)
  }

  /** Does `work`, one request that can be cancelled, during a turn. */
  async request<T>(options: RequestOptions, work: () => Promise<T>): Promise<T> {
    const { outcome, settled } = this.#requests.start(options, work)
    try {
      return await outcome
    } finally {
      await settled
    }
  }

  /** Refuses new calls, closes what is open and waits for the calls that are running. */
  async finish(): Promise<void> {
    this.#finished = true
    try {
      await this.#closeOpen?.()
    } catch (error) {
      this.#record(error)
    }
    await this.takeTurn()
  }

  /**
   * Opens what keeps its turn after the call that asked for it, until `released` settles: a portal
   * or a copy.
   */
  async #openLasting(
    guarded: boolean,
    options: RequestOptions,
    released: Promise<void>,
    { open, close }: Lasting,
  ): Promise<void> {
    const endTurn = await this.takeTurn(options.signal)
    if (guarded) {
      try {
        await this.request(options, () => this.#enter())
      } catch (error) {
        await this.#leave().catch(() => {})
        endTurn()
        throw error
      }
    }
    this.#closeOpen = close
    const release = async () => {
      this.#closeOpen = null
      try {
        await this.#leave()
      } catch {
        // The connection is gone, which the next call tells.
      }
      endTurn()
    }
    void released.then(release)
    try {
      await open(options)
      if (this.#finished) {
        // It was asked for before the end, which now waits for it.
        await close()
      }
    } catch (error) {
      throw this.#record(error)
    }
  }

  /**
   * Does `work` once the calls made before are over, within the limits of `options`. `onStop` is
   * that of `Requests.start`.
   */
  async #inTurn<T>(
    options: RequestOptions,
    work: () => Promise<T>,
    onStop?: () => boolean,
  ): Promise<T> {
    const endTurn = await this.takeTurn(options.signal)
    const { outcome, settled } = this.#requests.start(options, work, onStop)
    void settled.then(endTurn)
    try {
      return await outcome
    } catch (error) {
      throw this.#record(error)
    }
  }

  #record(error: unknown): unknown {
    if (error instanceof PgError) {
      this.#failure ??= error
    }
    return error
  }

  #checkUsable(): void {
    if (this.#finished) {
      throw new RefusedError("This transaction is over. Start another one.")
    }
    this.#channel.checkOpen()
  }

  /** Refuses what the rules do not let through, and returns the statements when they matter. */
  #check(sql: string): readonly Statement[] {
    const { readOnly, inTransaction } = this.#rules
    if (!readOnly && !inTransaction) {
      return []
    }
    const statements = splitStatements(sql, postgresqlDialect)
    for (const statement of statements) {
      if (inTransaction && statement.kind === "transaction") {
        const command = /^\w+/.exec(statement.text)?.[0].toUpperCase() ?? ""
        throw new RefusedError(
          `${command} is refused here: these statements already run in one transaction, which ends by itself. Remove it to run the rest.`,
        )
      }
      if (readOnly) {
        checkReadOnly(statement)
      }
    }
    return statements
  }

  /** Prepares the only statement of `sql`. The server refuses a text with several. */
  #single(sql: string): Single {
    const statements = this.#check(sql)
    if (!this.#rules.readOnly) {
      return { sql, guarded: false }
    }
    const only = statements.length === 1 ? statements[0] : undefined
    if (only?.kind !== "transaction") {
      return { sql, guarded: only?.kind !== "set" }
    }
    // What comes before is kept, so that the positions in errors stay right.
    return { sql: sql.slice(0, only.start) + beginReadOnly(only), guarded: false }
  }

  async #queryReadOnly(
    sql: string,
    statements: readonly Statement[],
  ): Promise<readonly ResultSet[]> {
    if (statements.length === 0) {
      return [await this.#guard(true, () => executeStatement(this.#channel, sql, [], this.#types))]
    }
    const results: ResultSet[] = []
    await this.#guard(false, async () => {
      for (const statement of statements) {
        const { kind } = statement
        if (kind === "transaction") {
          await this.#leave()
        } else if (kind !== "set" || statements.length > 1) {
          // SET alone runs nothing, and warns when it has no effect outside of a transaction.
          await this.#enter()
        }
        results.push(await this.#runOne(statement, sql.slice(0, statement.start)))
      }
    })
    return results
  }

  /** @param before the text in front of the statement, for the positions in errors. */
  async #runOne(statement: Statement, before: string): Promise<ResultSet> {
    const text = statement.kind === "transaction" ? beginReadOnly(statement) : statement.text
    try {
      return await executeStatement(this.#channel, text, [], this.#types)
    } catch (error) {
      throw error instanceof PgError ? movedBy(error, [...before].length) : error
    }
  }

  /** Does `work`, in a transaction that can only read when `guarded`, and closes ours after it. */
  async #guard<T>(guarded: boolean, work: () => Promise<T>): Promise<T> {
    let value: T
    try {
      if (guarded) {
        await this.#enter()
      }
      value = await work()
    } catch (error) {
      await this.#leave().catch(() => {})
      throw error
    }
    await this.#leave()
    return value
  }

  /** Opens a transaction that can only read, unless one is open. */
  async #enter(): Promise<void> {
    if (this.#channel.transactionState === "idle") {
      this.#channel.implicit = true
      await runQuery(this.#channel, "BEGIN READ ONLY")
    }
  }

  /** Closes the transaction `#enter` opened, if it did. */
  async #leave(): Promise<void> {
    if (this.#channel.implicit) {
      try {
        // It also keeps what SET and set_config changed, and rolls back after an error.
        await endTransaction(this.#channel, "COMMIT")
      } finally {
        this.#channel.implicit = false
      }
    }
  }
}

/**
 * Sends `COMMIT` or `ROLLBACK` until the session is out of its transaction, since a cancellation
 * meant for the statement before can stop it. A `COMMIT` cancelled that way undoes everything
 * without an error, so use it only where nothing was written.
 */
export async function endTransaction(
  channel: Channel,
  command: "COMMIT" | "ROLLBACK",
): Promise<void> {
  while (channel.transactionState !== "idle") {
    try {
      await runQuery(channel, command)
    } catch (error) {
      if (!isCancelled(error)) {
        throw error
      }
    }
  }
}
