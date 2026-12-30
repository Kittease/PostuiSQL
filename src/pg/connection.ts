import type {
  Connection,
  ConnectionTarget,
  Portal,
  RequestOptions,
  ServerInfo,
  SslMode,
  TransactionState,
} from "../core/connection.ts"
import { ConnectionError, cancelledError, PgError, RefusedError } from "../core/errors.ts"
import type { ResultSet, Value } from "../core/result.ts"
import type { TypeDefinition } from "../core/type-definition.ts"
import { Authenticator } from "./auth/authenticator.ts"
import { AuthenticationError } from "./auth/errors.ts"
import { sendCancelRequest } from "./cancel.ts"
import { Channel } from "./channel.ts"
import { ServerPortal } from "./portal.ts"
import { encodeCopyFail, encodeQuery, encodeStartup } from "./protocol/encode.ts"
import { maxTimeoutMs, Requests } from "./requests.ts"
import { copyRefusal, ResultCollector, toPgError } from "./results.ts"
import { Secret } from "./secret.ts"
import { type SessionSetup, setUpSession } from "./session.ts"
import { isLocalSocket, openSocket, SocketList, timeoutError } from "./socket.ts"
import { executeStatement } from "./statement.ts"
import { Turns } from "./turns.ts"
import { createTypeRegistry, type TypeRegistry } from "./types/index.ts"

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
}

/**
 * Opens a session on a server, as `ConnectionService.connect` describes.
 *
 * With `sslMode` `prefer`, a server that offers encryption but fails to set it up, or that refuses
 * this user when encrypted, is tried again without encryption.
 */
export async function connect(
  target: ConnectionTarget,
  password: string | null,
  options: ConnectOptions = {},
): Promise<Connection> {
  const { signal, timeoutMs = defaultTimeoutMs } = options
  if (signal?.aborted) {
    throw cancelledError()
  }
  const secret = password === null ? undefined : new Secret(password)
  const sockets = new SocketList()
  let cleanUp = () => {}
  try {
    return await new Promise<Connection>((resolve, reject) => {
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
      open(target, secret, options, sockets).then(resolve, reject)
    })
  } catch (error) {
    sockets.destroy()
    throw error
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
): Promise<Connection> {
  if (target.sslMode !== "prefer") {
    return openWith(target.sslMode, target, password, options, sockets)
  }
  try {
    return await openWith("prefer", target, password, options, sockets)
  } catch (error) {
    if (sockets.destroyed || !blamesEncryption(error)) {
      throw error
    }
    sockets.clear()
    try {
      return await openWith("disable", target, password, options, sockets)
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

async function openWith(
  sslMode: SslMode,
  target: ConnectionTarget,
  password: Secret | undefined,
  options: ConnectOptions,
  sockets: SocketList,
): Promise<Connection> {
  const { socket, encrypted } = await openSocket(target, sslMode, (opened) => sockets.add(opened))
  const channel = new Channel(socket)
  try {
    const warnings = await logIn(channel, target, password, options, encrypted)
    const setup = await setUpSession((sql) => runQuery(channel, sql), serverLimit(options))
    const server = describeServer(channel, encrypted)
    return new ServerConnection(channel, target, server, setup, warnings)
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
  password: Secret | undefined,
  options: ConnectOptions,
  encrypted: boolean,
): Promise<string[]> {
  const authenticator = new Authenticator(target.user, password)
  const warnings: string[] = []
  let authenticated = false
  await channel.exchange(encodeStartup(startupParameters(target, options)), (message) => {
    switch (message.type) {
      case "errorResponse":
        throw toPgError(message.fields)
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
  return warnings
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

/** Runs statements with the simple protocol, as `Connection.query` describes. */
async function runQuery(channel: Channel, sql: string): Promise<readonly ResultSet[]> {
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
 * The codecs that check the values of parameters. The labels of enums are left to the server, which
 * knows those added since the connection opened.
 */
function parameterTypes(types: readonly TypeDefinition[]): TypeRegistry {
  const registry = createTypeRegistry(types)
  for (const { kind, oid, name, arrayOid } of types) {
    if (kind === "enum") {
      registry.define({ kind: "other", oid, name, arrayOid, delimiter: "," })
    }
  }
  return registry
}

/** A session on a real server. */
class ServerConnection implements Connection {
  readonly target: ConnectionTarget
  readonly server: ServerInfo
  readonly warnings: readonly string[]
  readonly types: readonly TypeDefinition[]
  readonly #channel: Channel
  readonly #parameterTypes: TypeRegistry
  readonly #turns = new Turns()
  readonly #requests = new Requests(() => this.#sendCancel())

  constructor(
    channel: Channel,
    target: ConnectionTarget,
    server: ServerInfo,
    setup: SessionSetup,
    warnings: readonly string[],
  ) {
    this.#channel = channel
    this.target = target
    this.server = server
    this.warnings = [...warnings, ...setup.warnings]
    this.types = setup.types
    this.#parameterTypes = parameterTypes(setup.types)
  }

  get transactionState(): TransactionState {
    return this.#channel.transactionState
  }

  get closed(): boolean {
    return this.#channel.ended
  }

  async query(sql: string, options: RequestOptions = {}): Promise<readonly ResultSet[]> {
    return this.#inTurn(options, () => runQuery(this.#channel, sql))
  }

  async execute(
    sql: string,
    params: readonly Value[],
    options: RequestOptions = {},
  ): Promise<ResultSet> {
    return this.#inTurn(options, () =>
      executeStatement(this.#channel, sql, params, this.#parameterTypes),
    )
  }

  async openPortal(
    sql: string,
    params: readonly Value[],
    options: RequestOptions = {},
  ): Promise<Portal> {
    this.#channel.checkOpen()
    const types = this.#parameterTypes
    const portal = new ServerPortal(this.#channel, this.#requests, sql, params, types)
    const endTurn = await this.#turns.take(options.signal)
    void portal.released.then(endTurn)
    await portal.open(options)
    return portal
  }

  async cancel(): Promise<void> {
    await this.#requests.cancel()
  }

  async close(): Promise<void> {
    await this.#channel.close()
  }

  /** Does `work` once the calls made before are over, within the limits of `options`. */
  async #inTurn<T>(options: RequestOptions, work: () => Promise<T>): Promise<T> {
    this.#channel.checkOpen()
    const endTurn = await this.#turns.take(options.signal)
    const { outcome, settled } = this.#requests.start(options, work)
    void settled.then(endTurn)
    return outcome
  }

  async #sendCancel(): Promise<void> {
    const key = this.#channel.backendKey
    if (key === null) {
      throw new RefusedError(
        "This server does not let a statement be cancelled. Wait for its end, or close the connection.",
      )
    }
    await sendCancelRequest(this.target, this.server.encrypted, key)
  }
}
