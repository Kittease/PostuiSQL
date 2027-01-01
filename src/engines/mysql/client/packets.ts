// The packets of the MySQL protocol, which MariaDB shares.
import type { Value } from "../../../core/index.ts"
import { MysqlError } from "../errors.ts"
import { int4, lengthEncodedBytes, PacketReader, ProtocolViolation, zeroText } from "./bytes.ts"

/** The most bytes that one packet holds. A longer message goes on in the next one. */
export const largestPacket = 0xffffff

/** The first byte of an answer that is no row. */
export const answerKind = { ok: 0x00, more: 0x01, file: 0xfb, switch: 0xfe, error: 0xff } as const

/** The first byte of a request. */
export const command = {
  quit: 0x01,
  query: 0x03,
  ping: 0x0e,
  prepare: 0x16,
  execute: 0x17,
  forget: 0x19,
  fetch: 0x1c,
} as const

/** What the client and the server can do. Both must say it to use it. */
const capability = {
  /** MariaDB leaves it out of its greeting, and then has a second field of its own. */
  mysql: 0x1,
  /** An UPDATE counts the rows that it found, not only those that it changed. */
  foundRows: 0x2,
  connectWithDatabase: 0x8,
  protocol41: 0x200,
  tls: 0x800,
  transactions: 0x2000,
  secureConnection: 0x8000,
  multiResults: 0x20000,
  preparedMultiResults: 0x40000,
  pluginAuth: 0x80000,
  connectAttributes: 0x100000,
  pluginAuthLength: 0x200000,
  deprecateEof: 0x1000000,
} as const

/** What a server must have: all since MySQL 5.7.5 and MariaDB 10.2 do. */
const needed =
  capability.protocol41 |
  capability.secureConnection |
  capability.pluginAuth |
  capability.deprecateEof

/**
 * What the client can do besides. Two are left out on purpose: 0x80, with which the server can ask
 * for any file of this computer (`LOAD DATA LOCAL`), and 0x10000, several statements in one text.
 */
const wanted =
  needed |
  capability.foundRows |
  capability.transactions |
  capability.multiResults |
  capability.preparedMultiResults |
  capability.pluginAuthLength

/** In the second field of MariaDB: the names of the types that the protocol lacks, such as `json`. */
const extendedMetadata = 0x8

/** In the status of an answer. */
export const serverStatus = {
  inTransaction: 0x1,
  /** Another result follows. */
  moreResults: 0x8,
  /** The rows wait on the server, to be asked for. */
  cursorExists: 0x40,
  lastRowSent: 0x80,
} as const

/** utf8mb4_general_ci, which both servers know. The default of MySQL 8 is unknown to MariaDB. */
const charset = 45

/** The most bytes of a message that we accept, which is the most that a server can send: 1 GB. */
const longestMessage = 0x40000000

/** The first packet of the server. */
export interface Greeting {
  /** As the server writes it, such as `8.4.13` or `5.5.5-10.11.20-MariaDB`. */
  readonly version: string
  /** The number of the session, for `KILL QUERY`. */
  readonly connectionId: number
  /** 20 random bytes, which the answer to the login depends on. */
  readonly nonce: Buffer
  readonly capabilities: number
  /** The second field of MariaDB, 0 for MySQL. */
  readonly mariadbCapabilities: number
  /** The way to log in that the server proposes. The account can have another one. */
  readonly plugin: string
}

/** Describes one column of a result. */
export interface ColumnPacket {
  readonly schema: string
  readonly table: string
  /** The name of the table without its alias. */
  readonly originalTable: string
  readonly name: string
  readonly originalName: string
  /** The name of the type when MariaDB gives one, such as `json` or `uuid`. */
  readonly extendedType: string
  readonly charset: number
  readonly length: number
  readonly type: number
  readonly flags: number
  readonly decimals: number
}

/** A statement that the server has read, and keeps until it is told to forget it. */
export interface PreparedPacket {
  readonly id: number
  readonly columns: number
  readonly parameters: number
}

/** What a statement did. */
export interface DonePacket {
  readonly affectedRows: number
  readonly status: number
  readonly warnings: number
  /** Such as `Rows matched: 1  Changed: 0  Warnings: 0`. */
  readonly info: string
}

/** Reads the greeting. Throws a `MysqlError` when the server refuses us before the login. */
export function readGreeting(packet: Buffer): Greeting {
  const reader = new PacketReader(packet)
  const protocol = reader.int1()
  if (protocol === answerKind.error) {
    throw readError(packet)
  }
  if (protocol !== 10) {
    throw new ProtocolViolation("The server speaks another version of the protocol.")
  }
  const version = reader.zeroText()
  const connectionId = reader.int4()
  const start = reader.bytes(8)
  reader.bytes(1)
  const low = reader.int2()
  reader.bytes(3)
  const high = reader.int2()
  const nonceLength = reader.int1()
  reader.bytes(6)
  const secondField = reader.int4()
  const end = reader.bytes(Math.max(13, nonceLength - 8))
  // `>>> 0` keeps the number positive.
  const capabilities = (low | (high << 16)) >>> 0
  return {
    version,
    connectionId,
    nonce: Buffer.concat([start, end.subarray(0, 12)]),
    capabilities,
    mariadbCapabilities: (capabilities & capability.mysql) === 0 ? secondField : 0,
    plugin: reader.zeroText(),
  }
}

/** Whether the server has all that this client relies on. */
export function isRecentEnough({ capabilities }: Greeting): boolean {
  return (capabilities & needed) === needed
}

/** Whether the server can encrypt the connection. */
export function offersEncryption({ capabilities }: Greeting): boolean {
  return (capabilities & capability.tls) !== 0
}

/** Whether the columns of the results come with the names that only MariaDB gives. */
export function hasExtendedTypes({ mariadbCapabilities }: Greeting): boolean {
  return (mariadbCapabilities & extendedMetadata) !== 0
}

/**
 * The start of the answer to the greeting. Sent alone, it asks to encrypt the connection; the whole
 * answer then starts with the same bytes.
 */
export function encodeSettings(greeting: Greeting, encrypts: boolean, database: string): Buffer {
  const flags =
    (greeting.capabilities & (capability.mysql | capability.connectAttributes)) |
    wanted |
    (encrypts ? capability.tls : 0) |
    (database === "" ? 0 : capability.connectWithDatabase)
  return Buffer.concat([
    int4(flags),
    int4(longestMessage),
    Buffer.from([charset]),
    Buffer.alloc(19),
    int4(greeting.mariadbCapabilities & extendedMetadata),
  ])
}

/** What the answer to the greeting has after the settings. */
export interface LoginPacket {
  readonly user: string
  /** The plugin that made `answer`. */
  readonly plugin: string
  readonly answer: Buffer
  /** Empty for none. */
  readonly database: string
  /** What the server calls the program, in its list of sessions. */
  readonly applicationName: string
}

/** The whole answer to the greeting. `settings` comes from `encodeSettings`. */
export function encodeLogin(greeting: Greeting, settings: Buffer, login: LoginPacket): Buffer {
  const { user, plugin, answer, database, applicationName } = login
  const parts = [settings, zeroText(user), lengthEncodedBytes(answer)]
  if (database !== "") {
    parts.push(zeroText(database))
  }
  parts.push(zeroText(plugin))
  if ((greeting.capabilities & capability.connectAttributes) !== 0) {
    const attributes = ["_client_name", "PostuiSQL", "program_name", applicationName]
    const texts = attributes.map((text) => lengthEncodedBytes(Buffer.from(text, "utf8")))
    parts.push(lengthEncodedBytes(Buffer.concat(texts)))
  }
  return Buffer.concat(parts)
}

export function readError(packet: Buffer): MysqlError {
  const reader = new PacketReader(packet, 1)
  const code = reader.int2()
  let state = ""
  // A `#`, which is left out before the login.
  if (reader.peek() === 0x23) {
    state = reader.bytes(6).toString("latin1").slice(1)
  }
  return new MysqlError(code, state, reader.rest().toString("utf8"))
}

/** Reads the end of a statement, or of its rows. */
export function readDone(packet: Buffer): DonePacket {
  const reader = new PacketReader(packet, 1)
  const affectedRows = reader.lengthEncoded()
  // The last automatic id.
  reader.lengthEncoded()
  const status = reader.int2()
  const warnings = reader.int2()
  return { affectedRows, status, warnings, info: reader.rest().toString("utf8") }
}

/** @param hasExtended whether the server gives `extendedType`: see `hasExtendedTypes`. */
export function readColumn(packet: Buffer, hasExtended: boolean): ColumnPacket {
  const reader = new PacketReader(packet)
  // The catalog, which is always `def`.
  reader.lengthEncodedBytes()
  const schema = reader.lengthEncodedText()
  const table = reader.lengthEncodedText()
  const originalTable = reader.lengthEncodedText()
  const name = reader.lengthEncodedText()
  const originalName = reader.lengthEncodedText()
  let extendedType = ""
  if (hasExtended) {
    const parts = new PacketReader(reader.lengthEncodedBytes())
    while (parts.left > 0) {
      parts.int1()
      extendedType = parts.lengthEncodedText()
    }
  }
  reader.lengthEncoded()
  return {
    schema,
    table,
    originalTable,
    name,
    originalName,
    extendedType,
    charset: reader.int2(),
    length: reader.int4(),
    type: reader.int1(),
    flags: reader.int2(),
    decimals: reader.int1(),
  }
}

/** Reads the first answer to a statement to prepare. Its parameters follow, then its columns. */
export function readPrepared(packet: Buffer): PreparedPacket {
  const reader = new PacketReader(packet, 1)
  const id = reader.int4()
  const columns = reader.int2()
  return { id, columns, parameters: reader.int2() }
}

/** What the types of the protocol call a NULL, and a text that the server converts itself. */
const nullType = 0x06
const textType = 0xfd

/**
 * The rest of a command that runs a prepared statement. Every value is sent as text: the server
 * converts it to what the statement needs, as it does for a value in quotes.
 *
 * @param keepsRows whether the rows wait on the server, for `encodeFetch`.
 */
export function encodeExecute(id: number, values: readonly Value[], keepsRows: boolean): Buffer {
  const start = [int4(id), Buffer.from([keepsRows ? 1 : 0]), int4(1)]
  if (values.length === 0) {
    return Buffer.concat(start)
  }
  const nulls = Buffer.alloc(Math.ceil(values.length / 8))
  const types = Buffer.alloc(values.length * 2)
  const texts: Buffer[] = []
  for (const [index, value] of values.entries()) {
    types.writeUInt8(value === null ? nullType : textType, index * 2)
    if (value === null) {
      const at = Math.floor(index / 8)
      nulls.writeUInt8(nulls.readUInt8(at) | (1 << (index % 8)), at)
    } else {
      texts.push(lengthEncodedBytes(Buffer.from(value, "utf8")))
    }
  }
  return Buffer.concat([...start, nulls, Buffer.from([1]), types, ...texts])
}

/** The rest of a command that asks for the next rows of a statement. */
export function encodeFetch(id: number, limit: number): Buffer {
  return Buffer.concat([int4(id), int4(limit)])
}
