// A server of MySQL that behaves as a test needs: it asks for what no right server asks, or leaves in
// the middle. It imports nothing of the test runner, since native programs use it too.
import { readFileSync } from "node:fs"
import { type AddressInfo, connect, createServer, type Server, type Socket } from "node:net"
import { TLSSocket } from "node:tls"
import { fileURLToPath } from "node:url"

/** 20 bytes that a login depends on, always the same. */
export const fakeNonce = Buffer.from("abcdefghijklmnopqrst", "latin1")

/** How a fake server behaves. */
export interface FakeMysqlOptions {
  /** The plugin in its greeting: `mysql_native_password` unless given. */
  readonly plugin?: string
  /** As in the greeting: `8.4.13` unless given. */
  readonly version?: string
  /** The flags that it does not have. */
  readonly without?: number
  /** The certificate of `test/fixtures/tls/` that it encrypts with. It does not encrypt without. */
  readonly tls?: "server" | "self-signed"
  /** What it sends instead of a greeting, packet or not. */
  readonly greeting?: Buffer
  /** What it answers to each message of the client, the login first. It then says nothing more. */
  readonly answers?: readonly (readonly Buffer[])[]
  /** Leaves once the answers are given. */
  readonly leaves?: boolean
}

/** A fake server that listens on a port of 127.0.0.1. */
export interface FakeMysql {
  readonly port: number
  /** The messages that it received, the one that asks for encryption left out. */
  readonly received: readonly Buffer[]
  /** How many clients came. */
  readonly clients: () => number
  /** Resolves when a client has left. */
  readonly left: Promise<void>
  readonly stop: () => void
}

/** All that a recent server can do, encryption (0x800) left out. */
const allFlags = 0x1ffffff & ~0x800

/** Accepts the login, or ends a statement. */
export const okPacket: Buffer = Buffer.from([0, 0, 0, 2, 0, 0, 0])

/** Asks for another plugin. */
export function switchPacket(plugin: string, nonce: Buffer = fakeNonce): Buffer {
  return Buffer.concat([Buffer.from(`\xfe${plugin}\0`, "latin1"), nonce, Buffer.alloc(1)])
}

/** More of the same plugin. */
export function morePacket(data: Buffer): Buffer {
  return Buffer.concat([Buffer.from([1]), data])
}

export function errorPacket(code: number, state: string, message: string): Buffer {
  const start = Buffer.from([0xff, code % 256, Math.floor(code / 256)])
  return Buffer.concat([start, Buffer.from(state === "" ? message : `#${state}${message}`)])
}

/** Puts the header of a packet before its content. */
export function framed(content: Buffer, sequence: number): Buffer {
  const header = Buffer.alloc(4)
  header.writeUInt32LE(content.length, 0)
  header.writeUInt8(sequence, 3)
  return Buffer.concat([header, content])
}

/** The greeting of a server, without its header. */
export function greetingPacket(options: FakeMysqlOptions = {}): Buffer {
  const { plugin = "mysql_native_password", version = "8.4.13", without = 0 } = options
  const flags = (allFlags | (options.tls === undefined ? 0 : 0x800)) & ~without
  const numbers = Buffer.alloc(4)
  numbers.writeUInt32LE(flags, 0)
  return Buffer.concat([
    Buffer.from(`\x0a${version}\0`, "latin1"),
    Buffer.from([7, 0, 0, 0]),
    fakeNonce.subarray(0, 8),
    Buffer.alloc(1),
    numbers.subarray(0, 2),
    Buffer.from([45, 2, 0]),
    numbers.subarray(2, 4),
    Buffer.from([21]),
    Buffer.alloc(10),
    fakeNonce.subarray(8),
    Buffer.alloc(1),
    Buffer.from(`${plugin}\0`, "latin1"),
  ])
}

function start(server: Server): Promise<number> {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port))
  })
}

/** Starts a fake server, which runs until `stop`. */
export async function startFakeMysql(options: FakeMysqlOptions = {}): Promise<FakeMysql> {
  const received: Buffer[] = []
  const destroyers: (() => void)[] = []
  let clients = 0
  let tellLeft = () => {}
  const left = new Promise<void>((resolve) => {
    tellLeft = resolve
  })
  const keep = (socket: Socket) => {
    destroyers.push(() => socket.destroy())
    // The client may leave at any time.
    socket.on("error", () => {})
  }

  /** Returns what answers the messages of a client as its bytes come. */
  const serve = (socket: Socket): ((chunk: Buffer) => void) => {
    const answers = [...(options.answers ?? [])]
    let bytes = Buffer.alloc(0)
    return (chunk) => {
      bytes = Buffer.concat([bytes, chunk])
      while (bytes.length >= 4 && bytes.length >= 4 + bytes.readUIntLE(0, 3)) {
        const end = 4 + bytes.readUIntLE(0, 3)
        let sequence = bytes.readUInt8(3)
        received.push(Buffer.from(bytes.subarray(4, end)))
        bytes = bytes.subarray(end)
        for (const packet of answers.shift() ?? []) {
          sequence = (sequence + 1) % 256
          socket.write(framed(packet, sequence))
        }
        if (options.leaves === true && answers.length === 0) {
          socket.end()
        }
      }
    }
  }

  // The client starts TLS right after it asked for it, often in the same chunk: what belongs to TLS
  // goes through a server of its own, which sees it from its first byte.
  const { tls } = options
  let securePort = 0
  const servers: Server[] = []
  if (tls !== undefined) {
    const path = fileURLToPath(new URL(`../fixtures/tls/${tls}.crt`, import.meta.url))
    const cert = readFileSync(path)
    const key = readFileSync(path.replace(/crt$/, "key"))
    const inner = createServer((socket) => {
      keep(socket)
      const secure = new TLSSocket(socket, { isServer: true, cert, key })
      keep(secure)
      const answer = serve(secure)
      secure.on("data", (chunk: Buffer) => answer(chunk))
    })
    servers.push(inner)
    securePort = await start(inner)
  }

  const outer = createServer((socket) => {
    clients += 1
    keep(socket)
    socket.on("close", () => tellLeft())
    socket.write(options.greeting ?? framed(greetingPacket(options), 0))
    const answer = serve(socket)
    let first = Buffer.alloc(0)
    let pass: ((chunk: Buffer) => void) | null = tls === undefined ? answer : null
    socket.on("data", (chunk: Buffer) => {
      if (pass !== null) {
        pass(chunk)
        return
      }
      first = Buffer.concat([first, chunk])
      if (first.length < 36) {
        return
      }
      // The 32 bytes that ask for encryption. A login is longer.
      if (first.readUIntLE(0, 3) !== 32) {
        pass = answer
        pass(first)
        return
      }
      const inner = connect(securePort, "127.0.0.1")
      keep(inner)
      inner.on("data", (back: Buffer) => socket.write(back))
      inner.on("close", () => socket.destroy())
      socket.on("close", () => inner.destroy())
      pass = (more) => {
        inner.write(more)
      }
      pass(first.subarray(36))
    })
  })
  servers.push(outer)
  const port = await start(outer)
  return {
    port,
    received,
    clients: () => clients,
    left,
    stop: () => {
      for (const server of servers) {
        server.close()
      }
      for (const destroy of destroyers) {
        destroy()
      }
    },
  }
}
