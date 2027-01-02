// Opens a session on a server of MySQL or MariaDB: one client for both, since their packets are the
// same. It runs one command at a time, and does not connect again when it drops: see `connection.ts`.
import {
  ConnectionError,
  type ConnectionTarget,
  cancelledError,
  type Route,
  type Row,
  Secret,
  type ServerInfo,
  type SslMode,
  type Value,
} from "../../../core/index.ts"
import { maxTimeoutMs } from "../../../core/requests.ts"
import { reasonOf } from "../../../core/route.ts"
import { unencryptedWarning } from "../../../core/unencrypted.ts"
import { AnswerReader, type TextResult } from "./answers.ts"
import { int4, PacketReader, ProtocolViolation } from "./bytes.ts"
import { Channel } from "./channel.ts"
import { Authenticator, type Exposure, missingPassword } from "./login.ts"
import {
  answerKind,
  type ColumnPacket,
  command,
  encodeExecute,
  encodeFetch,
  encodeLogin,
  type Greeting,
  hasExtendedTypes,
  isRecentEnough,
  type PreparedPacket,
  readColumn,
  readDone,
  readError,
  readPrepared,
  serverStatus,
} from "./packets.ts"
import { type OpenSocket, openSocket, SocketList, strangerError, timeoutError } from "./socket.ts"

const defaultTimeoutMs = 10_000

/** Options of `openSession`. */
export interface SessionSettings {
  /**
   * Whether the user accepts that the password is sent in a form that the other side can read, when
   * nothing proves that it is the right server. Always given: nobody may forget to ask.
   */
  readonly allowCleartextPassword: boolean
  /** Aborting it gives up. */
  readonly signal?: AbortSignal | undefined
  /** How long to wait for an open session: 10 seconds unless given, and 0 for no limit. */
  readonly timeoutMs?: number | undefined
  /** The name of the program in `performance_schema`: `postuisql` unless given. */
  readonly applicationName?: string | undefined
  /**
   * For a session that serves another one: whether that one is encrypted. This one then is as well,
   * and never tries the other way.
   */
  readonly encrypted?: boolean | undefined
  /**
   * Whether the server has to be one of MariaDB, or has to be one of MySQL. Another one is refused
   * before it is given anything about the user. Without it, both are accepted.
   */
  readonly isMariaDb?: boolean | undefined
  /** As in `SessionOptions`. `timeoutMs` only starts once it is open. */
  readonly route?: Route | undefined
  /** What to do before the session is given, within the same limit of time. */
  readonly setUp?: ((session: Session) => Promise<void>) | undefined
}

/** A statement that the server has read. */
export interface PreparedStatement {
  readonly id: number
  /** What the server knows of each value. MariaDB knows nothing before it has them. */
  readonly parameters: readonly ColumnPacket[]
  /** The columns of its rows, or none. */
  readonly columns: readonly ColumnPacket[]
}

/** What running a prepared statement gave. */
export interface Execution {
  readonly results: readonly TextResult[]
  /** Whether the rows of its only result wait on the server. */
  readonly isWaiting: boolean
}

/** Some of the rows that waited on the server. */
export interface FetchedRows {
  readonly rows: readonly Row[]
  /** False when the server does not know yet: the next rows can then be none. */
  readonly isLast: boolean
}

/**
 * Opens a session on a server.
 *
 * With `sslMode` `prefer`, a server that offers encryption but fails to set it up is tried again
 * without encryption, and `warnings` says why.
 *
 * Nothing here keeps the session of a read-only target from writing: see `openConnection`.
 *
 * Rejects with a `ConnectionError`, and with the `MysqlError` of a server that refuses the login.
 */
export async function openSession(
  target: ConnectionTarget,
  password: string | null,
  settings: SessionSettings,
): Promise<Session> {
  const { signal, timeoutMs = defaultTimeoutMs, route } = settings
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
  const secret = password === null ? null : new Secret(password)
  const sockets = new SocketList()
  let cleanUp = () => {}
  try {
    return await new Promise<Session>((resolve, reject) => {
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
      open(target, secret, settings, sockets, routePort).then(resolve, reject)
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
  password: Secret | null,
  settings: SessionSettings,
  sockets: SocketList,
  routePort: number | undefined,
): Promise<Session> {
  if (settings.encrypted !== undefined) {
    const sslMode = settings.encrypted ? target.sslMode : "disable"
    return openWith(sslMode, target, password, settings, sockets, routePort, [])
  }
  try {
    return await openWith(target.sslMode, target, password, settings, sockets, routePort, [])
  } catch (error) {
    const isTls = error instanceof ConnectionError && error.problem === "tls"
    if (target.sslMode !== "prefer" || !isTls || sockets.destroyed) {
      throw error
    }
    sockets.clear()
    return openWith("disable", target, password, settings, sockets, routePort, [
      unencryptedWarning(error.message),
    ])
  }
}

/** @param known what the user should know already, whatever this try gives. */
async function openWith(
  sslMode: SslMode,
  target: ConnectionTarget,
  password: Secret | null,
  settings: SessionSettings,
  sockets: SocketList,
  routePort: number | undefined,
  known: readonly string[],
): Promise<Session> {
  try {
    const opened = await openSocket(
      target,
      sslMode,
      (socket) => sockets.add(socket),
      (greeting) => checkProduct(greeting, settings.isMariaDb),
      routePort,
    )
    if (settings.encrypted === true && !opened.encrypted) {
      throw new ConnectionError(
        "tls",
        "The server no longer offers encryption. Check its TLS settings.",
      )
    }
    const channel = new Channel(opened.socket, opened.sequence)
    const warnings = await logIn(channel, opened, target, password, settings)
    const session = new Session(channel, target, opened, [...known, ...warnings])
    await settings.setUp?.(session)
    return session
  } catch (error) {
    throw error instanceof ProtocolViolation ? strangerError(target) : error
  }
}

/** Logs in, and returns what the user should know about it. */
async function logIn(
  channel: Channel,
  { greeting, settings: start, exposure }: OpenSocket,
  target: ConnectionTarget,
  password: Secret | null,
  settings: SessionSettings,
): Promise<string[]> {
  const { user, database } = target
  const { allowCleartextPassword, applicationName = "postuisql" } = settings
  const authenticator = new Authenticator({ user, password, exposure, allowCleartextPassword })
  const { plugin, answer } = authenticator.start(greeting)
  const login = encodeLogin(greeting, start, { user, plugin, answer, database, applicationName })
  await channel.exchange(login, (packet) => {
    const kind = new PacketReader(packet).peek()
    if (kind === answerKind.ok) {
      return true
    }
    if (kind === answerKind.error) {
      const error = readError(packet)
      throw !authenticator.hasPassword && error.problem === "wrong-password"
        ? missingPassword(user)
        : error
    }
    const next = authenticator.answer(packet)
    if (next !== null) {
      channel.write(next)
    }
    return false
  })
  return authenticator.sentReadable ? warningsOf(exposure) : []
}

/** What to say once the password was sent in a form that the other side can read. */
function warningsOf(exposure: Exposure): string[] {
  switch (exposure) {
    case "any-server":
      return [
        "The password was sent to a server whose certificate was not checked. Use sslmode=verify-full to know which server receives it.",
      ]
    case "network":
      return [
        "The password was sent without encryption, so another server could have received it. Use sslmode=verify-full.",
      ]
    default:
      return []
  }
}

function isOfMariaDb({ version }: Greeting): boolean {
  return /mariadb/i.test(version)
}

/**
 * Throws for a server that is too old, or of the other product when one is asked for. The SQL of the
 * other is not read the same way: a comment that only MariaDB runs would pass for a comment.
 */
function checkProduct(greeting: Greeting, wantsMariaDb: boolean | undefined): void {
  if (!isRecentEnough(greeting)) {
    throw new ConnectionError(
      "protocol",
      "This server is too old for PostuiSQL. It needs MySQL 5.7 or MariaDB 10.2, or a later version.",
    )
  }
  if (wantsMariaDb !== undefined && wantsMariaDb !== isOfMariaDb(greeting)) {
    const [wanted, found] = wantsMariaDb ? ["MariaDB", "MySQL"] : ["MySQL", "MariaDB"]
    const id = found.toLowerCase()
    throw new ConnectionError(
      "protocol",
      `This is a server of ${found}, not of ${wanted}. Set engine = "${id}" in the profile, or start the URL with ${id}://.`,
    )
  }
}

/** Describes the server from the version in its greeting. */
function describeServer({ greeting, encrypted }: OpenSocket): ServerInfo {
  // MariaDB 10 pretends to be 5.5.5 first, for old programs that only read one digit.
  const version = greeting.version.replace(/^5\.5\.5-(?=\d+\.\d+\.\d+-MariaDB)/, "")
  return { version, versionNumber: parseVersion(version), encrypted }
}

/** Reads `8.4.13` as 80413 and `11.8.10-MariaDB-ubu2404` as 110810. */
export function parseVersion(version: string): number {
  const parts = /^(\d+)\.(\d+)(?:\.(\d+))?/.exec(version)
  return Number(parts?.[1] ?? 0) * 10_000 + Number(parts?.[2] ?? 0) * 100 + Number(parts?.[3] ?? 0)
}

/** An open session. It is over once it has dropped. */
export class Session {
  readonly target: ConnectionTarget
  readonly server: ServerInfo
  /** Whether it is a server of MariaDB, whatever the engine of the target. */
  readonly isMariaDb: boolean
  /** Its number on the server, which `KILL QUERY` takes. */
  readonly connectionId: number
  /** What the user should know about the way it was opened, as sentences to show. */
  readonly warnings: readonly string[]
  /** Carries the commands. */
  readonly channel: Channel
  readonly #hasExtendedTypes: boolean

  constructor(
    channel: Channel,
    target: ConnectionTarget,
    opened: OpenSocket,
    warnings: readonly string[],
  ) {
    this.channel = channel
    this.target = target
    this.server = describeServer(opened)
    this.isMariaDb = isOfMariaDb(opened.greeting)
    this.connectionId = opened.greeting.connectionId
    this.warnings = warnings
    this.#hasExtendedTypes = hasExtendedTypes(opened.greeting)
  }

  /**
   * Runs one statement as plain text: a value never comes as a part of it. Gives one result, or
   * several for a procedure.
   */
  async query(sql: string): Promise<readonly TextResult[]> {
    const reader = new AnswerReader("text", this.#hasExtendedTypes, null)
    await this.#read(command.query, Buffer.from(sql, "utf8"), reader)
    return reader.results
  }

  /** Has the server read one statement with a `?` for each value. It is kept until `forget`. */
  async prepare(sql: string): Promise<PreparedStatement> {
    let prepared: PreparedPacket | null = null
    let id = 0
    const columns: ColumnPacket[] = []
    let count = 0
    await this.channel.run(command.prepare, Buffer.from(sql, "utf8"), (packet) => {
      if (prepared !== null) {
        columns.push(readColumn(packet, this.#hasExtendedTypes))
        return columns.length === prepared.parameters + prepared.columns
      }
      if (new PacketReader(packet).peek() === answerKind.error) {
        throw readError(packet)
      }
      const first = readPrepared(packet)
      prepared = first
      id = first.id
      count = first.parameters
      return first.parameters + first.columns === 0
    })
    return { id, parameters: columns.slice(0, count), columns: columns.slice(count) }
  }

  /**
   * Runs a prepared statement with one value for each parameter.
   *
   * @param keepsRows whether the rows of a query wait on the server, for `fetch`.
   */
  async execute(id: number, values: readonly Value[], keepsRows: boolean): Promise<Execution> {
    const reader = new AnswerReader("binary", this.#hasExtendedTypes, null)
    await this.#read(command.execute, encodeExecute(id, values, keepsRows), reader)
    const isWaiting = ((reader.last?.status ?? 0) & serverStatus.cursorExists) !== 0
    return { results: reader.results, isWaiting }
  }

  /** Reads the next rows of a statement that `execute` left waiting. */
  async fetch(id: number, columns: readonly ColumnPacket[], limit: number): Promise<FetchedRows> {
    const reader = new AnswerReader("binary", this.#hasExtendedTypes, columns)
    await this.#read(command.fetch, encodeFetch(id, limit), reader)
    const isLast = ((reader.last?.status ?? 0) & serverStatus.lastRowSent) !== 0
    return { rows: reader.results[0]?.rows ?? [], isLast }
  }

  /** Lets the server forget a prepared statement, and the rows it did not send. */
  forget(id: number): void {
    this.channel.tell(command.forget, int4(id))
  }

  /** Asks whether a transaction is still open: an error does not tell, and some end it. */
  async refreshState(): Promise<void> {
    await this.channel.run(command.ping, Buffer.alloc(0), (packet) => {
      this.channel.inTransaction = (readDone(packet).status & serverStatus.inTransaction) !== 0
      return true
    })
  }

  async #read(code: number, body: Buffer, reader: AnswerReader): Promise<void> {
    await this.channel.run(code, body, (packet) => {
      const isOver = reader.take(packet)
      if (reader.last !== null) {
        this.channel.inTransaction = (reader.last.status & serverStatus.inTransaction) !== 0
      }
      return isOver
    })
  }

  /** Closes the session. Safe to call twice. */
  async close(): Promise<void> {
    await this.channel.close()
  }
}
