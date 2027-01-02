import type { ConnectionError } from "./errors.ts"
import type { Field, Notice, ResultSet, Row, Value } from "./result.ts"
import type { TypeDefinition } from "./type-definition.ts"

/** The supported values of `SslMode`, from the least to the most strict. */
export const sslModes = ["disable", "prefer", "require", "verify-ca", "verify-full"] as const

/** How strictly a connection is encrypted, with the meaning libpq gives each mode. */
export type SslMode = (typeof sslModes)[number]

/** Whether a text is a supported `SslMode`. */
export function isSslMode(value: string): value is SslMode {
  return (sslModes as readonly string[]).includes(value)
}

/** The supported values of `ChannelBinding`. The first one is the default. */
export const channelBindings = ["prefer", "require", "disable"] as const

/**
 * Whether a login is bound to the certificate of the server, so that nobody in between can pass it
 * on: when the server can (`prefer`), always or there is no login (`require`), or never (`disable`).
 */
export type ChannelBinding = (typeof channelBindings)[number]

/** Whether a text is a supported `ChannelBinding`. */
export function isChannelBinding(value: string): value is ChannelBinding {
  return (channelBindings as readonly string[]).includes(value)
}

/**
 * Where and how to connect. The password is never part of it, so it is safe to show. `fileTarget`
 * makes the one of an engine whose databases are files.
 */
export interface ConnectionTarget {
  readonly host: string
  readonly port: number
  /** Its name, or the whole path of its file. */
  readonly database: string
  readonly user: string
  readonly sslMode: SslMode
  /**
   * The certificate authorities to trust: the path of a file, or `system` for those of the machine.
   * Null when nobody chose. `PGSSLROOTCERT` may then choose, and without it they are also those of
   * the machine.
   */
  readonly sslRootCert: string | null
  /** Refuses every write, here and on the server. */
  readonly readOnly: boolean
  /**
   * Absent when nobody chose, which means `prefer` unless `PGCHANNELBINDING` chooses, and for an
   * engine whose `ProfileRules.fields` do not have it.
   */
  readonly channelBinding?: ChannelBinding | undefined
  /**
   * The id of its engine. Absent or undefined for PostgreSQL. `engineOf` of `src/engines` finds the
   * engine.
   */
  readonly engine?: string
  /**
   * Whether the user accepts that the password is sent as it is to a server that proves nothing.
   * Absent when not, and for an engine whose `ProfileRules.fields` do not have it.
   */
  readonly allowCleartextPassword?: boolean
  /**
   * The SSH server that leads to `host`, as `[user@]host[:port]`: `host` and `port` are then those
   * that it sees. Absent without a tunnel, and for an engine whose `ProfileRules.fields` do not have
   * it. `readSshServer` of `src/ssh` reads it.
   */
  readonly ssh?: string
}

/** What the server told us when the connection opened. */
export interface ServerInfo {
  /** As the server writes it, such as `18.1`. */
  readonly version: string
  /** For comparisons: 180001 for 18.1. */
  readonly versionNumber: number
  readonly encrypted: boolean
}

/**
 * Where the session stands: outside a transaction block, inside one, or inside one that an error
 * broke and that only accepts `ROLLBACK`.
 */
export type TransactionState = "idle" | "in-transaction" | "failed"

/** Options of anything that waits for the server. */
export interface RequestOptions {
  /** Aborting it cancels this request only, even if it still waits for its turn. */
  readonly signal?: AbortSignal
  /**
   * Cancels the request when it runs for longer than this, the wait for its turn not included.
   * There is no limit without it or with 0.
   */
  readonly timeoutMs?: number
}

/**
 * A way to the server of a target other than its address: a port of this machine that leads to it,
 * such as that of a tunnel. The target keeps the name of the server, for the messages and for the
 * check of its certificate. A target whose host is a Unix socket has no use for one.
 */
export interface Route {
  /**
   * The port of 127.0.0.1 to connect to, once the way is open. It is asked again for each session and
   * each cancel, since a way that closed can open again on another port.
   *
   * It has its own limit of time. Rejects with a `ConnectionError`, or as cancelled when `signal` is
   * aborted.
   */
  port(signal?: AbortSignal): Promise<number>
  /**
   * Why the way did not lead to the server the last time, when it knows: a session through it only sees
   * a connection that closes. Null when it knows nothing, which it can take a moment to say.
   */
  refusal?(): Promise<ConnectionError | null>
  /**
   * Gives the way back. A connection that was opened through it does it once it is closed. Whoever gave
   * the route does it when no connection was opened.
   */
  close?(): Promise<void>
}

/** What a new session can be opened with, besides where it goes. */
export interface SessionOptions extends RequestOptions {
  /** What the server calls the program, in its list of sessions for example. */
  readonly applicationName?: string | undefined
  /** Command-line options for the server session, such as `-c search_path=sales`. */
  readonly serverOptions?: string | undefined
  /** How to reach the server when it is not by its address. The connection keeps it, to open again. */
  readonly route?: Route | undefined
}

/** Options of `openPortal`. */
export interface PortalOptions extends RequestOptions {
  /**
   * Receives what the server says while the statement runs, as it says it: a portal keeps none of
   * it. It must not throw.
   */
  readonly onNotice?: (notice: Notice) => void
  /**
   * The most rows that will be read, for an engine that runs a query to its end before it gives the
   * first page: it then stops there. The others only run what is read, and ignore it.
   */
  readonly maxRows?: number | undefined
}

/** The next rows of a portal. */
export interface PortalPage {
  readonly rows: readonly Row[]
  /**
   * True when no row is left; the portal is then closed. When a page ends exactly with the last
   * row, the server may only say so with the next page, which is empty.
   */
  readonly done: boolean
}

/**
 * A running statement whose rows are read a page at a time.
 *
 * Its error rejects the call that meets it, after which the portal is closed. Outside of a
 * transaction block, the statement is only committed when the portal is done or closed.
 */
export interface Portal {
  readonly fields: readonly Field[]
  /**
   * The command tag, such as `INSERT 0 1`, which counts the rows of all the pages. Null until the
   * statement is over, or if it never is.
   */
  readonly command: string | null
  /** Reads at most `limit` rows. Once the portal is done, returns no rows. */
  fetch(limit: number, options?: RequestOptions): Promise<PortalPage>
  /**
   * Drops the rows not read yet, and cancels the page that is being read. Does nothing on a portal
   * that is done. Rejects when the statement failed since the last page: what it wrote is undone.
   */
  close(): Promise<void>
}

/** Options of `copyOut` and `copyIn`. Its limits cover the whole copy, the time of the caller included. */
export interface CopyOptions extends RequestOptions {
  /** Receives what the server says during the copy, as it says it. It must not throw. */
  readonly onNotice?: ((notice: Notice) => void) | undefined
}

/** Options of `copyOut`. */
export interface CopyOutOptions extends CopyOptions {
  /**
   * A query without parameters whose columns become `CopyOut.fields`, since COPY tells nothing of
   * its own. It does not run. Nobody can change its tables between this and the copy.
   */
  readonly describe?: string | undefined
}

/**
 * The data of a `COPY ... TO STDOUT`, in pieces of about 256 kB at most, unless one row is larger.
 * They are the bytes of the server, in UTF-8, and end with a whole row.
 *
 * Go through it once, with `for await`. The server waits while the caller does, so the memory does
 * not grow with the table. Leaving the loop early stops the copy. When it throws, what was read
 * before is only a part of the data.
 */
export interface CopyOut extends AsyncIterable<Buffer> {
  /** The columns of the query to `describe`, or none when there is no such query. */
  readonly fields: readonly Field[]
  /** How many rows the server sent. Null until the copy is over, or if it never is. */
  readonly rowCount: number | null
  /**
   * Stops the copy and drops what was not read. Does nothing on one that is over. Needed only when
   * nobody goes through the data. In a transaction block, stopping breaks the transaction.
   */
  close(): Promise<void>
}

/** Options of `Connection.transaction`. */
export interface TransactionOptions {
  /** Aborting it gives up the wait for its turn. Give it to the statements to cancel them too. */
  readonly signal?: AbortSignal
  /** Refuses every write, as a connection to a read-only target always does. */
  readonly readOnly?: boolean
}

/**
 * A transaction that is open, to run statements in it as on a `Connection`. It begins and ends by
 * itself: a statement that would do so, such as `COMMIT` or `SAVEPOINT`, is a `RefusedError`.
 */
export interface Transaction {
  query(sql: string, options?: RequestOptions): Promise<readonly ResultSet[]>
  execute(sql: string, params: readonly Value[], options?: RequestOptions): Promise<ResultSet>
  /** A portal still open at the end of the transaction is closed. */
  openPortal(sql: string, params: readonly Value[], options?: PortalOptions): Promise<Portal>
  /** As `Connection.copyOut`. A copy still open at the end of the transaction is closed. */
  copyOut?(sql: string, options?: CopyOutOptions): Promise<CopyOut>
  /** As `Connection.copyIn`. */
  copyIn?(sql: string, data: AsyncIterable<Buffer>, options?: CopyOptions): Promise<number>
}

/**
 * A connection to a server.
 *
 * It runs one statement at a time: a call made meanwhile waits for its turn, and an open portal
 * or a transaction keeps the turn until its end. A call rejects with a `ServerError` when the
 * server refuses the statement, after which the connection is still usable.
 *
 * When the server drops the connection, the calls already made reject with a `ConnectionError`:
 * nothing is sent twice, since it may have run. The next call connects again, once, and rejects if
 * it cannot. The one exception is a drop between two statements of a transaction opened with
 * `BEGIN`: the next call only reports it, so that the rest does not run outside of a transaction.
 *
 * When the target is read-only, the server refuses every write (`25006`), and a statement that
 * would lift that or change the role is a `RefusedError`.
 */
export interface Connection {
  readonly target: ConnectionTarget
  readonly server: ServerInfo
  /**
   * The number that the server gave to this session at the login, as `ServerSession.id`. It changes
   * after a reconnection. Null when the server gave none, and for an engine without sessions.
   */
  readonly sessionId: number | null
  /**
   * What the user should know about the way it was opened, as sentences to show: the password was
   * sent without encryption, for example. Usually empty. After a reconnection, it also says that
   * what the user had set for the session is gone.
   */
  readonly warnings: readonly string[]
  /**
   * The types of the database that are not built in, as they were when the connection opened. Give
   * them to `Engine.types` to read and check the values of a result by `Field.typeOid`.
   */
  readonly types: readonly TypeDefinition[]
  readonly transactionState: TransactionState
  /** True after `close`. A connection that dropped is not closed: the next call opens it again. */
  readonly closed: boolean
  /**
   * Runs one or more statements separated by semicolons and returns one result for each. The
   * first error stops the rest and rejects the call.
   */
  query(sql: string, options?: RequestOptions): Promise<readonly ResultSet[]>
  /**
   * Runs one statement whose `$1`, `$2`... are bound to `params`. The server infers their types.
   * Rejects with a `RefusedError`, before the statement runs, when a value cannot be of its type
   * or when values are missing or left over.
   */
  execute(sql: string, params: readonly Value[], options?: RequestOptions): Promise<ResultSet>
  /**
   * Starts one statement and leaves its rows on the server, to be read in pages. A statement that
   * returns no rows runs at once, and its portal is done. Another one may only run with the first
   * page.
   */
  openPortal(sql: string, params: readonly Value[], options?: PortalOptions): Promise<Portal>
  /**
   * Starts one `COPY ... TO STDOUT`, in the text or the CSV format, and gives its data. It keeps the
   * connection until the data is read to its end or the copy is closed. Rejects when the server
   * refuses the statement; an error that comes later is thrown by the loop that reads the data.
   *
   * Only PostgreSQL has `copyOut` and `copyIn`. Any other statement is a `RefusedError`.
   */
  copyOut?(sql: string, options?: CopyOutOptions): Promise<CopyOut>
  /**
   * Runs one `COPY ... FROM STDIN`, in the text or the CSV format, and returns how many rows it
   * added. All of them are added, or none when it rejects.
   *
   * `data` holds the bytes as the format wants them, in UTF-8, cut anywhere. It is only asked for the
   * next piece once the last one is on its way, and not at all when the server refuses the statement.
   * When it throws, nothing is added and the call rejects with that error. It is ended early when the
   * copy stops, and must not use the same connection. Pieces of 64 kB or more are the fastest.
   *
   * An error in the data has its place in `PgError.where`, such as `COPY orders, line 3, column id`.
   */
  copyIn?(sql: string, data: AsyncIterable<Buffer>, options?: CopyOptions): Promise<number>
  /**
   * Runs `run` in a transaction, which is committed when it returns and rolled back when it throws;
   * the error is then the one it threw. When a statement fails and `run` returns all the same,
   * nothing is written and the call rejects with the error of that statement.
   *
   * Use only the `Transaction` in `run`, and only until it returns: a call on the connection waits
   * for the end of the transaction, which would never come. Rejects with a `RefusedError` when the
   * session is already in a transaction, as they do not nest.
   */
  transaction<T>(
    run: (transaction: Transaction) => Promise<T>,
    options?: TransactionOptions,
  ): Promise<T>
  /**
   * Cancels the statement that is running; its call rejects with an error `isCancelled` accepts.
   * Does nothing when none is running. Resolves once the statement is over, and rejects when the
   * server cannot be asked: the statement then goes on.
   */
  cancel(): Promise<void>
  /** Closes the connection. Statements not finished reject. Safe to call twice. */
  close(): Promise<void>
}
