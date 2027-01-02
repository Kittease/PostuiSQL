import type {
  ConnectionTarget,
  CopyOptions,
  CopyOut,
  CopyOutOptions,
  Portal,
  PortalOptions,
  RequestOptions,
  Route,
  ServerInfo,
  SslMode,
  Transaction,
  TransactionOptions,
  TransactionState,
} from "../core/connection.ts"
import { ConnectionError, cancelledError, PgError, RefusedError } from "../core/errors.ts"
import { Secret } from "../core/index.ts"
import type { SessionConnection } from "../core/lasting.ts"
import { type CancelRequest, maxTimeoutMs, Requests } from "../core/requests.ts"
import type { ResultSet, Value } from "../core/result.ts"
import { reasonOf } from "../core/route.ts"
import type { TypeDefinition } from "../core/type-definition.ts"
import { unencryptedWarning } from "../core/unencrypted.ts"
import { Authenticator, type BindingRules } from "./auth/authenticator.ts"
import { certificateHash } from "./auth/certificate.ts"
import { AuthenticationError } from "./auth/errors.ts"
import { scramNonce } from "./auth/scram.ts"
import { sendCancelRequest } from "./cancel.ts"
import { Channel } from "./channel.ts"
import { encodeStartup } from "./protocol/encode.ts"
import { toPgError } from "./results.ts"
import { endTransaction, Runner, runQuery } from "./runner.ts"
import { type SessionSetup, setUpSession } from "./session.ts"
import { addressOf, isLocalSocket, openSocket, SocketList, timeoutError } from "./socket.ts"
import { type CodecRegistry, createTypeRegistry } from "./types/index.ts"

const defaultTimeoutMs = 10_000

/** Options of `connect`. */
export interface ConnectOptions extends RequestOptions {
  /** How long to wait for an open session: 10 seconds unless given, and 0 for no limit. */
  readonly timeoutMs?: number
  /** The name shown by `pg_stat_activity`: `postuisql` unless given. */
  readonly applicationName?: string
  /**
   * How long the server lets any statement of the session run (`statement_timeout`), 0 for no
   * limit. Without it, the server keeps the limit it has for this role and database. It also works
   * when we are gone, unlike the `timeoutMs` of a call.
   */
  readonly statementTimeoutMs?: number
  /** Command-line options for the server session, such as `-c search_path=sales`. */
  readonly serverOptions?: string
  /** As in `SessionOptions`. `timeoutMs` only starts once it is open. */
  readonly route?: Route | undefined
}

/**
 * Opens a session on a server. `openConnection` gives one that connects again when it drops.
 *
 * With `sslMode` `prefer`, a server that offers encryption but fails to set it up, or that refuses
 * this user when encrypted, is tried again without encryption, and `warnings` says why. It is not with
 * `channelBinding` `require`, nor when someone between us and the server was found out.
 */
export async function connect(
  target: ConnectionTarget,
  password: string | null,
  options: ConnectOptions = {},
): Promise<SessionConnection> {
  const { signal, timeoutMs = defaultTimeoutMs, route } = options
  if (signal?.aborted) {
    throw cancelledError()
  }
  let routePort: number | undefined
  if (route !== undefined) {
    routePort = await route.port(signal)
    if (signal?.aborted) {
      throw cancelledError()
    }
  }
  const secret = password === null ? undefined : new Secret(password)
  const sockets = new SocketList()
  let cleanUp = () => {}
  try {
    return await new Promise<SessionConnection>((resolve, reject) => {
      // Rejecting comes first: destroying a socket also makes `open` reject, for a lesser reason.
      const abort = () => reject(cancelledError())
      const timer =
        timeoutMs > 0
          ? setTimeout(() => reject(timeoutError(target)), Math.min(timeoutMs, maxTimeoutMs))
          : undefined
      signal?.addEventListener("abort", abort)
      cleanUp = () => {
        clearTimeout(timer)
        signal?.removeEventListener("abort", abort)
      }
      open(target, secret, options, sockets, routePort).then(resolve, reject)
    })
  } catch (error) {
    sockets.destroy()
    throw await reasonOf(error, route, signal)
  } finally {
    cleanUp()
  }
}

/** Opens a session, with a second try without encryption when `prefer` allows it. */
async function open(
  target: ConnectionTarget,
  password: Secret | undefined,
  options: ConnectOptions,
  sockets: SocketList,
  routePort: number | undefined,
): Promise<SessionConnection> {
  // Without encryption there is nothing to bind the login to.
  if (target.sslMode !== "prefer" || target.channelBinding === "require") {
    return openWith(target.sslMode, target, password, options, sockets, routePort, [])
  }
  try {
    return await openWith("prefer", target, password, options, sockets, routePort, [])
  } catch (error) {
    if (sockets.destroyed || !(error instanceof Error) || !blamesEncryption(error)) {
      throw error
    }
    sockets.clear()
    // A server without TLS gives the same answer twice: when the second try works, it had offered TLS.
    const reason =
      error instanceof ConnectionError
        ? error.message
        : `${addressOf(target)} refused the encrypted connection: ${error.message}.`
    try {
      return await openWith("disable", target, password, options, sockets, routePort, [
        unencryptedWarning(reason),
      ])
    } catch (second) {
      // Refused both ways: the first answer is about the connection the user would rather have.
      throw refusesConnection(second) ? error : second
    }
  }
}

function blamesEncryption(error: unknown): boolean {
  return (error instanceof ConnectionError && error.problem === "tls") || refusesConnection(error)
}

/** Whether the rules of the server (`pg_hba.conf`) do not let this user in from here. */
function refusesConnection(error: unknown): boolean {
  return error instanceof PgError && error.code === "28000"
}

/** @param known what the user should know already, whatever this try gives. */
async function openWith(
  sslMode: SslMode,
  target: ConnectionTarget,
  password: Secret | undefined,
  options: ConnectOptions,
  sockets: SocketList,
  routePort: number | undefined,
  known: readonly string[],
): Promise<SessionConnection> {
  const { socket, encrypted, certificate } = await openSocket(
    target,
    sslMode,
    (opened) => sockets.add(opened),
    routePort,
  )
  const mode = target.channelBinding ?? "prefer"
  if (mode === "require" && !encrypted) {
    throw new ConnectionError(
      "tls",
      `The connection to ${addressOf(target)} is not encrypted, and channel_binding=require needs it. No password was sent. Use sslmode=require on a server that has TLS, or choose channel_binding=prefer.`,
    )
  }
  const channel = new Channel(socket)
  try {
    const binding: BindingRules = {
      mode,
      encrypted,
      certificateHash:
        certificate === null || mode === "disable" ? null : certificateHash(certificate),
    }
    const authenticator = new Authenticator(target.user, password, scramNonce(), binding)
    const warnings = await logIn(channel, target, authenticator, options, encrypted)
    const setup = await setUpSession((sql) => runQuery(channel, sql), serverLimit(options))
    const server = describeServer(channel, encrypted)
    const told = [...known, ...warnings]
    return new ServerSession(channel, target, server, setup, told, options.route)
  } catch (error) {
    throw error instanceof AuthenticationError ? toConnectionError(error) : error
  }
}

/** The `statement_timeout` to set, in the whole milliseconds the server counts, or null. */
function serverLimit({ statementTimeoutMs }: ConnectOptions): number | null {
  if (statementTimeoutMs === undefined) {
    return null
  }
  return statementTimeoutMs > 0 ? Math.min(Math.ceil(statementTimeoutMs), maxTimeoutMs) : 0
}

/** Starts the session and returns what the user should know about it. */
async function logIn(
  channel: Channel,
  target: ConnectionTarget,
  authenticator: Authenticator,
  options: ConnectOptions,
  encrypted: boolean,
): Promise<string[]> {
  const warnings: string[] = []
  let authenticated = false
  await channel.exchange(encodeStartup(startupParameters(target, options)), (message) => {
    switch (message.type) {
      case "errorResponse": {
        const error = toPgError(message.fields)
        // Not an error of the server: it would be tried again without encryption.
        throw authenticator.checksBinding && refusesConnection(error)
          ? new ConnectionError(
              "login",
              `${addressOf(target)} refused the login because the encrypted connection does not lead straight to it: something between you and the server decrypts what you send. If it is a proxy that you trust, choose channel_binding=disable.`,
            )
          : error
      }
      case "noticeResponse":
        if (message.fields.severity === "WARNING") {
          warnings.push(message.fields.message)
        }
        return false
      case "readyForQuery":
        // Otherwise a false server could skip the proof that it knows the password.
        if (!authenticated) {
          throw new AuthenticationError(
            "protocol",
            "The server opened the session before the end of the login, so it may not be the one you expect. Check the host and the port.",
          )
        }
        return true
      default: {
        const answer = authenticator.answer(message)
        if (answer !== null) {
          channel.write(answer)
        }
        if (message.type === "authenticationOk") {
          authenticated = true
        }
        if (
          message.type === "authenticationCleartextPassword" &&
          !encrypted &&
          !isLocalSocket(target)
        ) {
          warnings.push(
            "The password was sent without encryption, so others on the network could read it. Use sslmode=require, or SCRAM passwords on the server.",
          )
        }
        return false
      }
    }
  })
  return authenticator.warning === null ? warnings : [...warnings, authenticator.warning]
}

function startupParameters(
  target: ConnectionTarget,
  options: ConnectOptions,
): Record<string, string> {
  const parameters: Record<string, string> = {
    user: target.user,
    database: target.database,
    client_encoding: "UTF8",
    application_name: options.applicationName ?? "postuisql",
  }
  if (options.serverOptions !== undefined) {
    parameters.options = options.serverOptions
  }
  if (target.readOnly) {
    // The server applies it after `options`, which therefore cannot lift it.
    parameters.default_transaction_read_only = "on"
  }
  return parameters
}

function describeServer(channel: Channel, encrypted: boolean): ServerInfo {
  const version = channel.parameters.get("server_version") ?? ""
  return { version, versionNumber: parseVersion(version), encrypted }
}

/** Reads `18.1 (Debian 18.1-1)`, `19beta1` or `9.6.3` as the server numbers its versions. */
export function parseVersion(version: string): number {
  const parts = /^(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(version)
  const major = Number(parts?.[1] ?? 0)
  const minor = Number(parts?.[2] ?? 0)
  // Before 10, the first two numbers made the major version.
  return major >= 10
    ? major * 10_000 + minor
    : major * 10_000 + minor * 100 + Number(parts?.[3] ?? 0)
}

/** Says a login we gave up in the terms of the core, the only ones the UI and the CLI know. */
function toConnectionError(error: AuthenticationError): ConnectionError {
  switch (error.problem) {
    case "password-missing":
      return new ConnectionError("password-missing", error.message)
    case "protocol":
      return new ConnectionError("protocol", error.message)
    default:
      return new ConnectionError("login", error.message)
  }
}

/**
 * The codecs that check the values of parameters. The labels of enums are left to the server, which
 * knows those added since the connection opened.
 */
function parameterTypes(types: readonly TypeDefinition[]): CodecRegistry {
  const registry = createTypeRegistry(types)
  for (const { kind, oid, name, arrayOid } of types) {
    if (kind === "enum") {
      registry.define({ kind: "other", oid, name, arrayOid, delimiter: "," })
    }
  }
  return registry
}

/** A session on a real server. */
class ServerSession implements SessionConnection {
  readonly target: ConnectionTarget
  readonly server: ServerInfo
  readonly warnings: readonly string[]
  readonly types: readonly TypeDefinition[]
  readonly #channel: Channel
  readonly #parameterTypes: CodecRegistry
  readonly #requests = new Requests(() => this.#sendCancel())
  readonly #runner: Runner
  readonly #route: Route | undefined
  /** Whether the transaction is one of `transaction`, which tells its caller about a drop. */
  #ownTransaction = false

  constructor(
    channel: Channel,
    target: ConnectionTarget,
    server: ServerInfo,
    setup: SessionSetup,
    warnings: readonly string[],
    route: Route | undefined,
  ) {
    this.#channel = channel
    this.#route = route
    this.target = target
    this.server = server
    this.warnings = [...warnings, ...setup.warnings]
    this.types = setup.types
    this.#parameterTypes = parameterTypes(setup.types)
    this.#runner = new Runner(channel, this.#requests, this.#parameterTypes, {
      readOnly: target.readOnly,
      inTransaction: false,
    })
  }

  /** Null when the server does not support cancelling, since it then gives no number. */
  get sessionId(): number | null {
    return this.#channel.backendKey?.processId ?? null
  }

  get transactionState(): TransactionState {
    return this.#channel.implicit ? "idle" : this.#channel.transactionState
  }

  get closed(): boolean {
    return this.#channel.ended
  }

  get lostTransaction(): boolean {
    return this.#channel.droppedInTransaction && !this.#ownTransaction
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

  async copyOut(sql: string, options?: CopyOutOptions): Promise<CopyOut> {
    return this.#runner.copyOut(sql, options)
  }

  async copyIn(sql: string, data: AsyncIterable<Buffer>, options?: CopyOptions): Promise<number> {
    return this.#runner.copyIn(sql, data, options)
  }

  async transaction<T>(
    run: (transaction: Transaction) => Promise<T>,
    options: TransactionOptions = {},
  ): Promise<T> {
    this.#channel.checkOpen()
    const endTurn = await this.#runner.takeTurn(options.signal)
    try {
      if (this.#channel.transactionState !== "idle") {
        throw new RefusedError(
          "A transaction is already open in this session. Commit it or roll it back, then try again.",
        )
      }
      this.#ownTransaction = true
      const readOnly = this.target.readOnly || options.readOnly === true
      return await this.#runTransaction(run, readOnly, options.signal)
    } finally {
      if (!this.#channel.ended) {
        this.#ownTransaction = false
      }
      endTurn()
    }
  }

  async cancel(): Promise<void> {
    await this.#requests.cancel()
  }

  async close(): Promise<void> {
    await this.#channel.close()
  }

  async #runTransaction<T>(
    run: (transaction: Transaction) => Promise<T>,
    readOnly: boolean,
    signal: AbortSignal | undefined,
  ): Promise<T> {
    const channel = this.#channel
    const send = (sql: string, options: RequestOptions) =>
      this.#runner.request(options, () => runQuery(channel, sql))
    const inside = new Runner(channel, this.#requests, this.#parameterTypes, {
      readOnly,
      inTransaction: true,
    })
    let value: T
    try {
      await send(readOnly ? "BEGIN READ ONLY" : "BEGIN", { signal })
      try {
        value = await run(inside)
      } finally {
        await inside.finish()
      }
      if (channel.transactionState === "failed") {
        throw inside.failure ?? abortedError()
      }
      await send("COMMIT", {})
    } catch (error) {
      await endTransaction(channel, "ROLLBACK").catch(() => {
        // The connection is gone, and the transaction with it.
      })
      throw error
    }
    return value
  }

  #sendCancel(): CancelRequest {
    const key = this.#channel.backendKey
    if (key === null) {
      throw new RefusedError(
        "This server does not let a statement be cancelled. Wait for its end, or close the connection.",
      )
    }
    const { encrypted } = this.server
    return sendCancelRequest(this.target, encrypted, key, this.#channel.gone, this.#route)
  }
}

/** For a page of a portal that failed without anybody noticing. */
function abortedError(): PgError {
  return new PgError({
    severity: "ERROR",
    code: "25P02",
    message: "A statement of the transaction failed, so nothing was written.",
  })
}
