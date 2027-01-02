// Servers on this machine that behave as a test needs, since the development server has no TLS and
// always follows the protocol.
import { readFileSync } from "node:fs"
import { type AddressInfo, connect, createServer, type Server, type Socket } from "node:net"
import { after } from "node:test"
import { connect as connectTls, TLSSocket } from "node:tls"
import { fileURLToPath } from "node:url"

/** What a request to cancel has in place of the version of the protocol. */
const cancelRequestCode = 80877102

/** What a request for encryption has there. */
const sslRequestCode = 80877103

/** A certificate of `test/fixtures/tls/` whose key is there too. */
export type CertificateName = "server" | "self-signed" | "sha384" | "ed25519"

/** The path of a certificate of `test/fixtures/tls/`, all made for `localhost`. */
export function certificate(name: "ca" | CertificateName): string {
  return fileURLToPath(new URL(`../fixtures/tls/${name}.crt`, import.meta.url))
}

/** Listens on a free port of 127.0.0.1 until the end of the tests, and returns the port. */
export async function listen(onConnection: (socket: Socket) => void): Promise<number> {
  const destroyers: (() => void)[] = []
  const server = createServer((socket) => {
    destroyers.push(() => socket.destroy())
    // The client may leave at any time.
    socket.on("error", () => {})
    onConnection(socket)
  })
  after(() => {
    server.close()
    for (const destroy of destroyers) {
      destroy()
    }
  })
  return start(server)
}

function start(server: Server): Promise<number> {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port))
  })
}

/** A port of 127.0.0.1 where nothing listens. */
export async function closedPort(): Promise<number> {
  const server = createServer()
  const port = await start(server)
  await new Promise<void>((resolve) => server.close(() => resolve()))
  return port
}

/**
 * Puts TLS in front of the PostgreSQL server that listens on `serverPort`, as a server with
 * `ssl = on` does: it accepts to encrypt, then passes everything on.
 */
export function listenWithTls(
  serverPort: number,
  name: CertificateName = "server",
): Promise<number> {
  const cert = readFileSync(certificate(name))
  const key = readFileSync(certificate(name).replace(/crt$/, "key"))
  return listen((socket) => {
    // The request for encryption is the first thing a client sends.
    socket.once("data", () => {
      socket.write("S")
      const secure = new TLSSocket(socket, { isServer: true, cert, key })
      const server = connect(serverPort, "127.0.0.1")
      secure.on("error", () => {})
      server.on("error", () => {})
      // PostgreSQL would keep a login that nobody finishes for a minute.
      secure.on("close", () => server.destroy())
      server.on("close", () => secure.destroy())
      secure.pipe(server)
      passOn(server, secure)
    })
  })
}

/**
 * Gives to a socket what another one receives, and stops reading while it has no room, so that the
 * sender waits too. `pipe` does it in Node, but not natively: scriptc 0.6.0 then reads without end
 * and keeps everything in memory.
 */
function passOn(from: Socket, to: Socket): void {
  from.on("data", (chunk: Buffer) => {
    if (!to.write(chunk)) {
      from.pause()
    }
  })
  to.on("drain", () => from.resume())
  from.on("end", () => to.end())
}

/** The end of a TLS handshake that a server refuses (`handshake_failure`), before any encryption. */
const handshakeFailure = Buffer.from([0x15, 3, 3, 0, 2, 2, 40])

/**
 * Listens in front of a server, and accepts to encrypt but fails each TLS handshake. The clients that
 * ask for no encryption are passed on.
 *
 * @param protocol `requestLength` gives how many bytes of the first message ask for encryption, or 0
 * when it does not, and `accepted` is what the server answers.
 */
export function listenWithBrokenTls(
  serverPort: number,
  protocol: { readonly requestLength: (first: Buffer) => number; readonly accepted: string },
): Promise<number> {
  return listen((client) => {
    const server = connect(serverPort, "127.0.0.1")
    server.on("error", () => {})
    client.on("close", () => server.destroy())
    server.pipe(client)
    client.once("data", (first: Buffer) => {
      const length = protocol.requestLength(first)
      if (length === 0) {
        server.on("close", () => client.destroy())
        server.write(first)
        client.pipe(server)
        return
      }
      server.destroy()
      client.write(protocol.accepted)
      const fail = () => client.end(handshakeFailure)
      // The handshake can come in the same bytes as the request.
      if (first.length > length) {
        fail()
      } else {
        client.once("data", fail)
      }
    })
  })
}

/** How a client of PostgreSQL asks for encryption, for `listenWithBrokenTls`. */
export const postgresqlTls = {
  requestLength: (first: Buffer): number =>
    first.length >= 8 && first.readInt32BE(4) === sslRequestCode ? 8 : 0,
  accepted: "S",
}

/** How a client of MySQL or MariaDB asks for encryption. The server does not answer it. */
export const mysqlTls = {
  requestLength: (first: Buffer): number =>
    first.length >= 36 && (first.readUInt32LE(4) & 0x800) !== 0 ? 36 : 0,
  accepted: "",
}

/** Someone between the client and a server that has TLS, who reads all that they say. */
export interface Eavesdropper {
  readonly port: number
  /** What the clients sent so far once it was decrypted, one character for each byte. */
  heard(): string
}

/**
 * Listens in front of a PostgreSQL server that has TLS. It decrypts what each client sends, with a
 * certificate of its own, and encrypts it again for the server. With the certificate of the server,
 * nobody can notice it.
 *
 * @param change what the clients receive in place of some bytes of the server.
 */
export async function eavesdrop(
  serverPort: number,
  name: CertificateName,
  change: (fromServer: Buffer) => Buffer = (bytes) => bytes,
): Promise<Eavesdropper> {
  const cert = readFileSync(certificate(name))
  const key = readFileSync(certificate(name).replace(/crt$/, "key"))
  let text = ""
  const port = await listen((socket) => {
    const upstream = connect(serverPort, "127.0.0.1")
    upstream.on("error", () => {})
    upstream.on("close", () => socket.destroy())
    socket.on("close", () => upstream.destroy())
    socket.once("data", (request: Buffer) => {
      upstream.write(request)
      // The server accepts to encrypt.
      upstream.once("data", (answer: Buffer) => {
        const server = connectTls({ socket: upstream, rejectUnauthorized: false })
        server.on("error", () => {})
        server.once("secureConnect", () => {
          socket.write(answer)
          const client = new TLSSocket(socket, { isServer: true, cert, key })
          client.on("error", () => {})
          client.on("data", (chunk: Buffer) => {
            text += chunk.toString("latin1")
            server.write(chunk)
          })
          server.on("data", (chunk: Buffer) => client.write(change(chunk)))
          server.on("close", () => client.destroy())
          client.on("close", () => server.destroy())
        })
      })
    })
  })
  return { port, heard: () => text }
}

/** A way to the server that keeps the requests to cancel until it is told to pass them on. */
export interface HeldCancels {
  readonly port: number
  /** Resolves when a request to cancel is held. */
  readonly held: Promise<void>
  /** Passes on the requests held so far. */
  release(): void
}

/** Listens in front of the PostgreSQL server on `serverPort`, as a slow network would behave. */
export async function holdCancels(serverPort: number): Promise<HeldCancels> {
  const waiting: (() => void)[] = []
  let tellHeld = () => {}
  const held = new Promise<void>((resolve) => {
    tellHeld = resolve
  })
  const port = await listen((client) => {
    const server = connect(serverPort, "127.0.0.1")
    server.on("error", () => {})
    server.on("close", () => client.destroy())
    server.pipe(client)
    client.once("data", (first: Buffer) => {
      if (first.length >= 8 && first.readInt32BE(4) === cancelRequestCode) {
        // Kept even if the client leaves: closing a connection does not take back what was sent.
        waiting.push(() => server.write(first))
        tellHeld()
        return
      }
      client.on("close", () => server.destroy())
      server.write(first)
      client.pipe(server)
    })
  })
  const release = () => {
    for (const pass of waiting) {
      pass()
    }
  }
  return { port, held, release }
}

/** A message as a server sends it. The characters of `body` are bytes. */
export function serverMessage(type: string, body: string): Buffer {
  const bytes = Buffer.from(`${type}0000${body}`, "latin1")
  bytes.writeInt32BE(bytes.length - 1, 1)
  return bytes
}

/** An error as a server sends it. */
export function serverError(severity: string, code: string, message: string): Buffer {
  return serverMessage("E", `S${severity}\0V${severity}\0C${code}\0M${message}\0\0`)
}

/** What a server sends when a login succeeds and the session is ready. */
export const welcome: Buffer = Buffer.concat([
  serverMessage("R", "\0\0\0\0"),
  serverMessage("S", "server_version\x0018.1\0"),
  serverMessage("Z", "I"),
])

/** The same, from a server that lets statements be cancelled with the key `KEY!` of process 7. */
export const welcomeWithKey: Buffer = Buffer.concat([
  serverMessage("R", "\0\0\0\0"),
  serverMessage("K", "\0\0\0\x07KEY!"),
  serverMessage("Z", "I"),
])

/** The end of a request without a result. It also answers what we send once the login is done. */
export const ready: Buffer = serverMessage("Z", "I")
