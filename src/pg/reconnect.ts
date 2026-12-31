// A connection that outlives its session: when the server drops it, the next call opens another.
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
} from "../core/connection.ts"
import { ConnectionError, cancelledError } from "../core/errors.ts"
import { Secret } from "../core/index.ts"
import type { ResultSet, Value } from "../core/result.ts"
import type { TypeDefinition } from "../core/type-definition.ts"
import { type ConnectOptions, connect, type Session } from "./connection.ts"

const reconnected =
  "The connection was lost and opened again. What the last session held is gone: settings changed with SET, temporary tables, prepared statements."

/**
 * Opens a connection, as `ConnectionService.connect` describes. It keeps the password in memory to
 * connect again with the same options.
 */
export async function openConnection(
  target: ConnectionTarget,
  password: string | null,
  options: ConnectOptions = {},
): Promise<Connection> {
  const secret = password === null ? null : new Secret(password)
  const session = await connect(target, password, options)
  const { timeoutMs, applicationName, statementTimeoutMs, serverOptions } = options
  return new LastingConnection(session, (signal) =>
    connect(target, secret === null ? null : secret.reveal(), {
      signal,
      timeoutMs,
      applicationName,
      statementTimeoutMs,
      serverOptions,
    }),
  )
}

class LastingConnection implements Connection {
  readonly #open: (signal: AbortSignal) => Promise<Session>
  #session: Session
  /** The attempt to connect again that is running, which every call waits for. */
  #opening: Promise<void> | null = null
  #abort = new AbortController()
  #closed = false
  #reconnected = false
  /** Whether the loss of the transaction of this session was told. */
  #told = false

  constructor(session: Session, open: (signal: AbortSignal) => Promise<Session>) {
    this.#session = session
    this.#open = open
  }

  get target(): ConnectionTarget {
    return this.#session.target
  }

  get server(): ServerInfo {
    return this.#session.server
  }

  get warnings(): readonly string[] {
    const { warnings } = this.#session
    return this.#reconnected ? [...warnings, reconnected] : warnings
  }

  get types(): readonly TypeDefinition[] {
    return this.#session.types
  }

  get transactionState(): TransactionState {
    return this.#session.transactionState
  }

  get closed(): boolean {
    return this.#closed
  }

  async query(sql: string, options: RequestOptions = {}): Promise<readonly ResultSet[]> {
    const session = await this.#live(options.signal)
    return session.query(sql, options)
  }

  async execute(
    sql: string,
    params: readonly Value[],
    options: RequestOptions = {},
  ): Promise<ResultSet> {
    const session = await this.#live(options.signal)
    return session.execute(sql, params, options)
  }

  async openPortal(
    sql: string,
    params: readonly Value[],
    options: PortalOptions = {},
  ): Promise<Portal> {
    const session = await this.#live(options.signal)
    return session.openPortal(sql, params, options)
  }

  async transaction<T>(
    run: (transaction: Transaction) => Promise<T>,
    options: TransactionOptions = {},
  ): Promise<T> {
    const session = await this.#live(options.signal)
    return session.transaction(run, options)
  }

  async cancel(): Promise<void> {
    if (this.#opening !== null) {
      this.#abort.abort()
      return
    }
    await this.#session.cancel()
  }

  async close(): Promise<void> {
    this.#closed = true
    this.#abort.abort()
    await this.#session.close()
  }

  /** The session to use, opened again if it dropped. Calls get it in the order they were made. */
  async #live(signal: AbortSignal | undefined): Promise<Session> {
    this.#checkOpen()
    const told = this.#told
    await readSockets()
    this.#checkOpen()
    if (this.#session.closed) {
      if (this.#session.lostTransaction && !told) {
        this.#told = true
        // Rejects with the reason. Going on would run the rest of the transaction outside of it.
        await this.#session.query("")
      }
      if (signal?.aborted) {
        // Nobody would wait for the attempt, nor handle its failure.
        throw cancelledError()
      }
      this.#opening ??= this.#reopen()
      await orAborted(this.#opening, signal)
      this.#checkOpen()
    }
    return this.#session
  }

  async #reopen(): Promise<void> {
    this.#abort = new AbortController()
    try {
      const session = await this.#open(this.#abort.signal)
      if (this.#closed) {
        await session.close()
        return
      }
      this.#session = session
      this.#reconnected = true
      this.#told = false
    } finally {
      this.#opening = null
    }
  }

  #checkOpen(): void {
    if (this.#closed) {
      throw new ConnectionError("closed", "The connection is closed. Connect again.")
    }
  }
}

/**
 * Lets the program read what the sockets received, so that a session the server ended is known to
 * be over before a statement is sent. Two turns, as the first may come before the next read.
 */
async function readSockets(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(() => resolve()))
  await new Promise<void>((resolve) => setImmediate(() => resolve()))
}

/** Follows `promise`, but stops waiting when `signal` aborts. */
function orAborted(promise: Promise<void>, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(cancelledError())
    if (signal?.aborted) {
      abort()
      return
    }
    signal?.addEventListener("abort", abort)
    const cleanUp = () => signal?.removeEventListener("abort", abort)
    promise.then(
      () => {
        cleanUp()
        resolve()
      },
      (error: unknown) => {
        cleanUp()
        reject(error)
      },
    )
  })
}
