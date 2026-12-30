// Servers on this machine that behave as a test needs, since the development server has no TLS and
// always follows the protocol.
import { readFileSync } from "node:fs"
import { type AddressInfo, connect, createServer, type Server, type Socket } from "node:net"
import { after } from "node:test"
import { TLSSocket } from "node:tls"
import { fileURLToPath } from "node:url"

/** The path of a certificate of `test/fixtures/tls/`, all made for `localhost`. */
export function certificate(name: "ca" | "server" | "self-signed"): string {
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
  name: "server" | "self-signed" = "server",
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
      server.pipe(secure)
    })
  })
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
