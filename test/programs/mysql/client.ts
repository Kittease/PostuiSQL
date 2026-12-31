// A client for MySQL and MariaDB, just large enough to answer the questions of TSQL-148.
import { readFileSync } from "node:fs"
import * as net from "node:net"
import * as tls from "node:tls"
import { int2, int4, lengthEncodedBytes, PacketReader, zeroText } from "./bytes.ts"
import { firstAnswer, parsecAnswer, sealPassword } from "./login.ts"
import {
  type Column,
  capability,
  type Done,
  type Greeting,
  mariadbExtendedMetadata,
  moreResults,
  readColumn,
  readDone,
  readError,
  readGreeting,
} from "./packets.ts"
import { binaryText, plainText } from "./values.ts"

/** utf8mb4_general_ci, which both servers know. The default of MySQL 8 is unknown to MariaDB. */
const charset = 45
const largestPacket = 0xffffff

const cursorReadOnly = 1
const cursorExists = 0x40
const lastRowSent = 0x80

export interface Options {
  readonly host: string
  readonly port: number
  readonly user: string
  readonly password: string
  readonly database: string
  /** `verify` checks the certificate and the host, `authority` only the certificate. */
  readonly tls: "off" | "any" | "authority" | "verify"
  /** The path of the certificate of the authority, for the last two. */
  readonly authority: string
  readonly multiStatements: boolean
}

export interface Result extends Done {
  readonly columns: Column[]
  readonly rows: (string | null)[][]
}

/** The connection ended, and what the server said before. */
export class Dropped extends Error {}

/** Cuts what a socket receives into packets, and gives them one by one. */
class Packets {
  /** The number that the next packet we send must have. */
  sequence = 0
  readonly #socket: net.Socket
  #received: Buffer[] = []
  #size = 0
  /** The parts of a packet of more than 16 MB. */
  #parts: Buffer[] = []
  #ready: Buffer[] = []
  #waiting: (() => void) | null = null
  #end: string | null = null

  constructor(socket: net.Socket) {
    this.#socket = socket
    socket.on("data", (chunk: Buffer) => this.#receive(chunk))
    socket.on("error", (error: Error) => this.#stop(error.message))
    socket.on("close", () => this.#stop("closed"))
  }

  send(body: Buffer): void {
    let at = 0
    // A body of exactly 16 MB is followed by an empty packet.
    for (let more = true; more; ) {
      const part = body.subarray(at, at + largestPacket)
      const header = int4(part.length)
      header.writeUInt8(this.sequence, 3)
      this.sequence = (this.sequence + 1) % 256
      this.#socket.write(Buffer.concat([header, part]))
      at += part.length
      more = part.length === largestPacket
    }
  }

  async next(): Promise<Buffer> {
    for (;;) {
      const packet = this.#ready.shift()
      if (packet !== undefined) {
        return packet
      }
      if (this.#end !== null) {
        throw new Dropped(this.#end)
      }
      await new Promise<void>((resolve) => {
        this.#waiting = resolve
      })
    }
  }

  close(): void {
    this.#socket.end()
  }

  #receive(chunk: Buffer): void {
    this.#received.push(chunk)
    this.#size += chunk.length
    if (this.#size < 4) {
      return
    }
    let all = this.#received.length === 1 ? chunk : null
    if (all === null) {
      const first = this.#received[0] ?? chunk
      if (first.length >= 4 && this.#size < 4 + first.readUIntLE(0, 3)) {
        return
      }
      all = Buffer.concat(this.#received)
    }
    let at = 0
    while (all.length - at >= 4) {
      const length = all.readUIntLE(at, 3)
      if (all.length - at < 4 + length) {
        break
      }
      this.sequence = (all.readUInt8(at + 3) + 1) % 256
      this.#parts.push(all.subarray(at + 4, at + 4 + length))
      at += 4 + length
      if (length < largestPacket) {
        this.#ready.push(
          this.#parts.length === 1 ? (this.#parts[0] ?? chunk) : Buffer.concat(this.#parts),
        )
        this.#parts = []
      }
    }
    this.#received = at === all.length ? [] : [all.subarray(at)]
    this.#size = all.length - at
    this.#wake()
  }

  #stop(reason: string): void {
    this.#end ??= reason
    this.#wake()
  }

  #wake(): void {
    const wake = this.#waiting
    this.#waiting = null
    wake?.()
  }
}

export class Client {
  readonly greeting: Greeting
  /** The plugins and the paths that the login went through. */
  readonly steps: string[]
  /** The version of TLS, or an empty text. */
  readonly encryption: string
  readonly #packets: Packets
  readonly #extended: boolean

  constructor(packets: Packets, greeting: Greeting, steps: string[], encryption: string) {
    this.#packets = packets
    this.greeting = greeting
    this.steps = steps
    this.encryption = encryption
    this.#extended = (greeting.mariadbCapabilities & mariadbExtendedMetadata) !== 0
  }

  /** Runs one text, and gives a result for each statement in it, or for each of a procedure. */
  async query(sql: string): Promise<Result[]> {
    this.#command(0x03, Buffer.from(sql, "utf8"))
    return this.#results(false)
  }

  /** Runs one statement with its values apart, sent as text. */
  async execute(sql: string, values: (string | null)[]): Promise<Result[]> {
    this.#command(0x16, Buffer.from(sql, "utf8"))
    const answer = await this.#answer()
    const reader = new PacketReader(answer, 1)
    const id = reader.int4()
    const columns = reader.int2()
    const parameters = reader.int2()
    for (let left = columns + parameters; left > 0; left--) {
      await this.#packets.next()
    }
    if (parameters !== values.length) {
      throw new Error(`The statement has ${parameters} parameters.`)
    }
    const nulls = Buffer.alloc(Math.ceil(values.length / 8))
    const types: Buffer[] = []
    const texts: Buffer[] = []
    for (const [index, value] of values.entries()) {
      types.push(int2(value === null ? 0x06 : 0xfd))
      if (value === null) {
        const at = Math.floor(index / 8)
        nulls.writeUInt8(nulls.readUInt8(at) | (1 << (index % 8)), at)
      } else {
        texts.push(lengthEncodedBytes(Buffer.from(value, "utf8")))
      }
    }
    const bound = values.length === 0 ? [] : [nulls, Buffer.from([1]), ...types, ...texts]
    this.#command(0x17, Buffer.concat([int4(id), Buffer.from([0]), int4(1), ...bound]))
    const results = await this.#results(true)
    this.#command(0x19, int4(id))
    return results
  }

  /** Reads the rows of a SELECT in pages of `size`, which the server keeps meanwhile. */
  async pages(sql: string, size: number, onPage: (rows: number) => void): Promise<void> {
    this.#command(0x16, Buffer.from(sql, "utf8"))
    const prepared = new PacketReader(await this.#answer(), 1)
    const id = prepared.int4()
    for (let left = prepared.int2(); left > 0; left--) {
      await this.#packets.next()
    }
    this.#command(0x17, Buffer.concat([int4(id), Buffer.from([cursorReadOnly]), int4(1)]))
    const columns: Column[] = []
    for (let left = new PacketReader(await this.#answer()).lengthEncoded(); left > 0; left--) {
      columns.push(readColumn(await this.#packets.next(), this.#extended))
    }
    let status = readDone(await this.#answer()).status
    if ((status & cursorExists) === 0) {
      throw new Error("The server opened no cursor.")
    }
    while ((status & lastRowSent) === 0) {
      this.#command(0x1c, Buffer.concat([int4(id), int4(size)]))
      let rows = 0
      let packet = await this.#answer()
      while (packet.readUInt8(0) !== 0xfe) {
        binaryRow(packet, columns)
        rows += 1
        packet = await this.#answer()
      }
      status = readDone(packet).status
      onPage(rows)
    }
    this.#command(0x19, int4(id))
  }

  /** Waits for what the server says without being asked, which is only why it leaves. */
  async farewell(): Promise<string> {
    const packet = await this.#packets.next()
    const { code, message } = readError(packet)
    return `${code} ${message}`
  }

  close(): void {
    this.#command(0x01, Buffer.alloc(0))
    this.#packets.close()
  }

  #command(code: number, body: Buffer): void {
    this.#packets.sequence = 0
    this.#packets.send(Buffer.concat([Buffer.from([code]), body]))
  }

  async #answer(): Promise<Buffer> {
    const packet = await this.#packets.next()
    if (packet.readUInt8(0) === 0xff) {
      throw readError(packet)
    }
    return packet
  }

  async #results(binary: boolean): Promise<Result[]> {
    const results: Result[] = []
    for (;;) {
      const result = await this.#result(binary)
      results.push(result)
      if ((result.status & moreResults) === 0) {
        return results
      }
    }
  }

  async #result(binary: boolean): Promise<Result> {
    const first = await this.#answer()
    const kind = first.readUInt8(0)
    if (kind === 0) {
      return resultOf(readDone(first), [], [])
    }
    if (kind === 0xfb) {
      // LOAD DATA LOCAL: the server names a file of this machine and wants it.
      throw new Error("The server asked for a file, which it never may.")
    }
    const columns: Column[] = []
    for (let left = new PacketReader(first).lengthEncoded(); left > 0; left--) {
      columns.push(readColumn(await this.#packets.next(), this.#extended))
    }
    const rows: (string | null)[][] = []
    for (;;) {
      const packet = await this.#answer()
      if (packet.readUInt8(0) === 0xfe && packet.length < largestPacket) {
        return resultOf(readDone(packet), columns, rows)
      }
      rows.push(binary ? binaryRow(packet, columns) : textRow(packet, columns))
    }
  }
}

function resultOf(done: Done, columns: Column[], rows: (string | null)[][]): Result {
  const { affectedRows, lastInsertId, status, info } = done
  return { affectedRows, lastInsertId, status, info, columns, rows }
}

function textRow(packet: Buffer, columns: Column[]): (string | null)[] {
  const reader = new PacketReader(packet)
  const row: (string | null)[] = []
  for (const column of columns) {
    if (reader.peek() === 0xfb) {
      reader.int1()
      row.push(null)
    } else {
      row.push(plainText(reader, column))
    }
  }
  return row
}

function binaryRow(packet: Buffer, columns: Column[]): (string | null)[] {
  const reader = new PacketReader(packet, 1)
  // The first two bits of the map are not used.
  const nulls = reader.bytes(Math.floor((columns.length + 9) / 8))
  const row: (string | null)[] = []
  for (const [index, column] of columns.entries()) {
    const bit = index + 2
    const isNull = (nulls.readUInt8(Math.floor(bit / 8)) & (1 << (bit % 8))) !== 0
    row.push(isNull ? null : binaryText(reader, column))
  }
  return row
}

function dial(options: Options): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: options.host, port: options.port })
    socket.on("error", (error: Error) => reject(new Dropped(error.message)))
    socket.once("connect", () => {
      socket.setNoDelay(true)
      resolve(socket)
    })
  })
}

/** Reads the greeting without keeping a listener, since TLS may take the socket over. */
function greet(socket: net.Socket): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    let received = Buffer.alloc(0)
    socket.on("close", () => reject(new Dropped("closed before the greeting")))
    const listen = () => {
      socket.once("data", (chunk: Buffer) => {
        received = Buffer.concat([received, chunk])
        if (received.length < 4 || received.length < 4 + received.readUIntLE(0, 3)) {
          listen()
          return
        }
        resolve(received.subarray(4))
      })
    }
    listen()
  })
}

function encrypt(socket: net.Socket, options: Options): Promise<tls.TLSSocket> {
  return new Promise((resolve, reject) => {
    const checks = options.tls === "authority" || options.tls === "verify"
    const secure = tls.connect({
      socket,
      host: options.host,
      servername: net.isIP(options.host) === 0 ? options.host : undefined,
      ca: checks ? [readFileSync(options.authority, "utf8")] : undefined,
      rejectUnauthorized: checks,
      checkServerIdentity: (host, certificate) =>
        options.tls === "verify" ? tls.checkServerIdentity(host, certificate) : undefined,
    })
    secure.on("error", (error: Error) => reject(error))
    secure.once("secureConnect", () => resolve(secure))
  })
}

/** Opens a session. Throws a `ServerError` when the server refuses it. */
export async function connect(options: Options): Promise<Client> {
  const socket = await dial(options)
  const greeting = readGreeting(await greet(socket))
  // A MariaDB server leaves this flag out of its greeting, and reads the second field of flags only
  // when the client leaves it out too.
  let flags =
    (greeting.capabilities & capability.mysql) |
    capability.foundRows |
    capability.protocol41 |
    capability.transactions |
    capability.secureConnection |
    capability.multiResults |
    capability.preparedMultiResults |
    capability.pluginAuth |
    capability.pluginAuthLength |
    capability.deprecateEof
  if (options.database !== "") {
    flags |= capability.connectWithDb
  }
  if (options.multiStatements) {
    flags |= capability.multiStatements
  }
  if (options.tls !== "off") {
    flags |= capability.tls
    if ((greeting.capabilities & capability.tls) === 0) {
      socket.destroy()
      throw new Error("The server does not offer encryption.")
    }
  }
  const settings = Buffer.concat([
    int4(flags),
    int4(largestPacket + 1),
    Buffer.from([charset]),
    Buffer.alloc(19),
    int4(greeting.mariadbCapabilities & mariadbExtendedMetadata),
  ])
  let packets: Packets
  let encryption = ""
  if (options.tls === "off") {
    packets = new Packets(socket)
    packets.sequence = 1
  } else {
    const header = int4(settings.length)
    header.writeUInt8(1, 3)
    socket.write(Buffer.concat([header, settings]))
    const secure = await encrypt(socket, options)
    encryption = secure.getProtocol() ?? "unknown"
    packets = new Packets(secure)
    packets.sequence = 2
  }
  const steps = await login(packets, greeting, settings, options)
  return new Client(packets, greeting, steps, encryption)
}

async function login(
  packets: Packets,
  greeting: Greeting,
  settings: Buffer,
  options: Options,
): Promise<string[]> {
  const encrypted = options.tls !== "off"
  const password = Buffer.from(options.password, "utf8")
  let { plugin, nonce } = greeting
  const steps = [plugin]
  const first = firstAnswer(plugin, password, nonce, encrypted) ?? Buffer.alloc(0)
  packets.send(
    Buffer.concat([
      settings,
      zeroText(options.user),
      lengthEncodedBytes(first),
      options.database === "" ? Buffer.alloc(0) : zeroText(options.database),
      zeroText(plugin),
    ]),
  )
  for (;;) {
    const packet = await packets.next()
    const kind = packet.readUInt8(0)
    if (kind === 0) {
      return steps
    }
    if (kind === 0xff) {
      throw readError(packet)
    }
    if (kind === 0xfe) {
      const reader = new PacketReader(packet, 1)
      plugin = reader.zeroText()
      const data = reader.rest()
      // 20 bytes and a zero, or the 32 bytes of the two plugins that only MariaDB has.
      nonce = data.subarray(0, data.length > 21 ? 32 : 20)
      steps.push(`switch to ${plugin}`)
      const answer = firstAnswer(plugin, password, nonce, encrypted)
      if (answer === null) {
        packets.close()
        throw new Error(`The account uses ${plugin}, which is not supported.`)
      }
      packets.send(answer)
      continue
    }
    // More of the same plugin. MariaDB leaves out the first byte when nothing can be confused.
    const data = kind === 1 ? packet.subarray(1) : packet
    if (plugin === "parsec") {
      steps.push("salt")
      packets.send(parsecAnswer(password, nonce, data))
    } else if (plugin === "caching_sha2_password" && data.length === 1 && data.readUInt8(0) === 3) {
      steps.push("fast path")
    } else if (plugin === "caching_sha2_password" && data.length === 1 && data.readUInt8(0) === 4) {
      if (encrypted) {
        steps.push("full path in TLS")
        packets.send(Buffer.concat([password, Buffer.alloc(1)]))
      } else {
        steps.push("full path with the RSA key")
        packets.send(Buffer.from([2]))
      }
    } else if (plugin === "caching_sha2_password") {
      packets.send(sealPassword(password, nonce, data.toString("utf8")))
    } else {
      throw new Error(`${plugin} sent something that is not known.`)
    }
  }
}
