// The packets of the MySQL protocol that this client reads.
import { PacketReader } from "./bytes.ts"

/** Abilities that the client and the server must share to use them. */
export const capability = {
  mysql: 0x1,
  foundRows: 0x2,
  connectWithDb: 0x8,
  localFiles: 0x80,
  protocol41: 0x200,
  tls: 0x800,
  transactions: 0x2000,
  secureConnection: 0x8000,
  multiStatements: 0x10000,
  multiResults: 0x20000,
  preparedMultiResults: 0x40000,
  pluginAuth: 0x80000,
  pluginAuthLength: 0x200000,
  deprecateEof: 0x1000000,
} as const

/** Of the second field that only MariaDB has: the names of the types that the protocol lacks. */
export const mariadbExtendedMetadata = 0x8

export const moreResults = 0x8

/** The first packet of the server. */
export interface Greeting {
  readonly version: string
  readonly threadId: number
  readonly nonce: Buffer
  readonly capabilities: number
  readonly mariadbCapabilities: number
  readonly plugin: string
}

export interface Column {
  readonly schema: string
  readonly table: string
  readonly originalTable: string
  readonly name: string
  readonly originalName: string
  /** The name of the type when MariaDB gives one, such as `json` or `uuid`. */
  readonly extended: string
  readonly charset: number
  readonly type: number
  readonly flags: number
  readonly decimals: number
}

/** What a statement did. */
export interface Done {
  readonly affectedRows: number
  readonly lastInsertId: number
  readonly status: number
  readonly info: string
}

/** An error that the server reports. */
export class ServerError extends Error {
  readonly code: number
  readonly state: string

  constructor(code: number, state: string, message: string) {
    super(message)
    this.code = code
    this.state = state
  }
}

export function readGreeting(packet: Buffer): Greeting {
  const reader = new PacketReader(packet)
  const protocol = reader.int1()
  if (protocol === 0xff) {
    // Refused before the login: the host is blocked, or there are too many connections.
    throw readError(packet)
  }
  if (protocol !== 10) {
    throw new Error(`The server speaks version ${protocol} of the protocol.`)
  }
  const version = reader.zeroText()
  const threadId = reader.int4()
  const start = reader.bytes(8)
  reader.bytes(1)
  const low = reader.int2()
  reader.bytes(3)
  const high = reader.int2()
  const nonceLength = reader.int1()
  reader.bytes(6)
  const mariadbCapabilities = reader.int4()
  const end = reader.bytes(Math.max(13, nonceLength - 8))
  const nonce = Buffer.concat([start, end.subarray(0, end.length - 1)])
  // `>>> 0` keeps the number positive.
  const capabilities = (low | (high << 16)) >>> 0
  return { version, threadId, nonce, capabilities, mariadbCapabilities, plugin: reader.zeroText() }
}

export function readError(packet: Buffer): ServerError {
  const reader = new PacketReader(packet, 1)
  const code = reader.int2()
  let state = ""
  if (reader.left > 0 && reader.peek() === 0x23) {
    state = reader.bytes(6).toString("latin1").slice(1)
  }
  return new ServerError(code, state, reader.rest().toString("utf8"))
}

export function readDone(packet: Buffer): Done {
  const reader = new PacketReader(packet, 1)
  const affectedRows = reader.lengthEncoded()
  const lastInsertId = reader.lengthEncoded()
  const status = reader.int2()
  reader.int2()
  return { affectedRows, lastInsertId, status, info: reader.rest().toString("utf8") }
}

export function readColumn(packet: Buffer, hasExtended: boolean): Column {
  const reader = new PacketReader(packet)
  reader.lengthEncodedBytes()
  const schema = reader.lengthEncodedText()
  const table = reader.lengthEncodedText()
  const originalTable = reader.lengthEncodedText()
  const name = reader.lengthEncodedText()
  const originalName = reader.lengthEncodedText()
  let extended = ""
  if (hasExtended) {
    const parts = new PacketReader(reader.lengthEncodedBytes())
    while (parts.left > 0) {
      parts.int1()
      extended = parts.lengthEncodedText()
    }
  }
  reader.lengthEncoded()
  const charset = reader.int2()
  reader.int4()
  const type = reader.int1()
  const flags = reader.int2()
  const decimals = reader.int1()
  return {
    schema,
    table,
    originalTable,
    name,
    originalName,
    extended,
    charset,
    type,
    flags,
    decimals,
  }
}
