// Opens a session on a server of MySQL or MariaDB: one client for both, since their packets are the
// same. It does not connect again when it drops, and runs plain statements only.
import {
  ConnectionError,
  type ConnectionTarget,
  cancelledError,
  RefusedError,
  type Row,
  Secret,
  type ServerInfo,
  type SslMode,
  type Value,
} from "../../../core/index.ts"
import { PacketReader, ProtocolViolation } from "./bytes.ts"
import { Channel } from "./channel.ts"
import { Authenticator, type Exposure, missingPassword } from "./login.ts"
import {
  answerKind,
  type ColumnPacket,
  command,
  encodeLogin,
  hasExtendedTypes,
  isRecentEnough,
  largestPacket,
  moreResults,
  readColumn,
  readDone,
  readError,
} from "./packets.ts"
import { type OpenSocket, openSocket, SocketList, strangerError, timeoutError } from "./socket.ts"

const defaultTimeoutMs = 10_000

/** A longer delay would overflow the timer, which then fires at once. */
const maxTimeoutMs = 2 ** 31 - 1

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
}

/** What one statement gave, as the server wrote it. */
export interface TextResult {
  readonly columns: readonly ColumnPacket[]
  readonly rows: readonly Row[]
  readonly affectedRows: number
  readonly warnings: number
  readonly info: string
}

/**
 * Opens a session on a server.
 *
 * With `sslMode` `prefer`, a server that offers encryption but fails to set it up is tried again
 * without encryption.
 *
 * Rejects with a `ConnectionError`, with the `MysqlError` of a server that refuses the login, and with
 * a `RefusedError` for a read-only target, which this client cannot keep read-only yet.
 */
export async function openSession(
  target: ConnectionTarget,
  password: string | null,
  settings: SessionSettings,
): Promise<Session> {
  const { signal, timeoutMs = defaultTimeoutMs } = settings
  if (target.readOnly) {
    throw new RefusedError(
      "PostuiSQL cannot make sure that nothing is written on this server, so it does not open a read-only profile there. Set read_only = false, and use an account that can only read.",
    )
  }
  if (signal?.aborted) {
    throw cancelledError()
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
      open(target, secret, settings, sockets).then(resolve, reject)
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
  password: Secret | null,
  settings: SessionSettings,
  sockets: SocketList,
): Promise<Session> {
  try {
    return await openWith(target.sslMode, target, password, settings, sockets)
  } catch (error) {
    const isTls = error instanceof ConnectionError && error.problem === "tls"
    if (target.sslMode !== "prefer" || !isTls || sockets.destroyed) {
      throw error
    }
    sockets.clear()
    return openWith("disable", target, password, settings, sockets)
  }
}

async function openWith(
  sslMode: SslMode,
  target: ConnectionTarget,
  password: Secret | null,
  settings: SessionSettings,
  sockets: SocketList,
): Promise<Session> {
  try {
    const opened = await openSocket(target, sslMode, (socket) => sockets.add(socket))
    if (!isRecentEnough(opened.greeting)) {
      throw new ConnectionError(
        "protocol",
        "This server is too old for PostuiSQL. It needs MySQL 5.7 or MariaDB 10.2, or a later version.",
      )
    }
    const channel = new Channel(opened.socket, opened.sequence)
    const warnings = await logIn(channel, opened, target, password, settings)
    return new Session(channel, target, opened, warnings)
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
    this.isMariaDb = /mariadb/i.test(opened.greeting.version)
    this.connectionId = opened.greeting.connectionId
    this.warnings = warnings
    this.#hasExtendedTypes = hasExtendedTypes(opened.greeting)
  }

  /**
   * Runs one statement as plain text, for our own needs: a value typed by the user is never part of
   * it. Gives one result, or several for a procedure. Values are read as UTF-8 text.
   */
  async query(sql: string): Promise<readonly TextResult[]> {
    const results: TextResult[] = []
    let columns: ColumnPacket[] = []
    let rows: Row[] = []
    /** How many columns are still to come, or null before the first packet of a result. */
    let columnsLeft: number | null = null
    await this.channel.run(command.query, Buffer.from(sql, "utf8"), (packet) => {
      const reader = new PacketReader(packet)
      const kind = reader.peek()
      if (columnsLeft !== null && columnsLeft > 0) {
        columns.push(readColumn(packet, this.#hasExtendedTypes))
        columnsLeft -= 1
        return false
      }
      if (kind === answerKind.error) {
        throw readError(packet)
      }
      const isFirst = columnsLeft === null
      if (isFirst && kind === answerKind.file) {
        // We never said that we can, so a right server never asks.
        throw new ProtocolViolation(
          "The server asked for a file of this computer, and PostuiSQL never sends one.",
        )
      }
      // A row can start with the same byte as the end, but is then as long as a packet can be.
      const isEnd = isFirst
        ? kind === answerKind.ok
        : kind === answerKind.switch && packet.length < largestPacket
      if (isEnd) {
        const { affectedRows, status, warnings, info } = readDone(packet)
        results.push({ columns, rows, affectedRows, warnings, info })
        columns = []
        rows = []
        columnsLeft = null
        return (status & moreResults) === 0
      }
      if (isFirst) {
        columnsLeft = reader.lengthEncoded()
      } else {
        rows.push(readTextRow(reader, columns.length))
      }
      return false
    })
    return results
  }

  /** Closes the session. Safe to call twice. */
  async close(): Promise<void> {
    await this.channel.close()
  }
}

/** Reads a row of a plain statement, where each value is text. */
function readTextRow(reader: PacketReader, count: number): Value[] {
  const row: Value[] = []
  for (let left = count; left > 0; left--) {
    if (reader.peek() === 0xfb) {
      reader.int1()
      row.push(null)
    } else {
      row.push(reader.lengthEncodedText())
    }
  }
  return row
}
