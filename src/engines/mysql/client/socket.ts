// Opens the socket of a session: TCP or a Unix socket, encrypted as `sslMode` asks. In the protocol of
// MySQL the server speaks first, and its greeting says whether it can encrypt the connection.
import { readFileSync } from "node:fs"
import * as net from "node:net"
import * as tls from "node:tls"
import { ConnectionError, type ConnectionTarget, type SslMode } from "../../../core/index.ts"
import { tlsFailure } from "../../../core/unencrypted.ts"
import { packetHeader } from "./channel.ts"
import type { Exposure } from "./login.ts"
import { encodeSettings, type Greeting, offersEncryption, readGreeting } from "./packets.ts"

/** Time without traffic after which the system checks that the server is still there. */
const keepAliveDelayMs = 30_000

/** The longest greeting that a server sends is far below. Another program can say anything. */
const longestGreeting = 4096

/** A socket ready for the login. */
export interface OpenSocket {
  readonly socket: net.Socket
  readonly greeting: Greeting
  /** The start of the login, which the server may have received already. */
  readonly settings: Buffer
  /** The number of the next packet to send. */
  readonly sequence: number
  readonly encrypted: boolean
  readonly exposure: Exposure
}

/** The sockets opened for one purpose. Once destroyed, it lets no other one live. */
export class SocketList {
  /** Functions, since scriptc has no typed array of sockets. */
  #destroyers: (() => void)[] = []
  #destroyed = false

  get destroyed(): boolean {
    return this.#destroyed
  }

  add(socket: net.Socket): void {
    this.#destroyers.push(() => socket.destroy())
    if (this.#destroyed) {
      this.clear()
    }
  }

  /**
   * Destroys the sockets opened so far, before another try. The last one goes first: Node crashes
   * when the socket below goes before the one of TLS, as the handshake ends.
   */
  clear(): void {
    for (const destroy of this.#destroyers.reverse()) {
      destroy()
    }
    this.#destroyers = []
  }

  destroy(): void {
    this.#destroyed = true
    this.clear()
  }
}

/** Whether the host is the path of a Unix socket, which stays on this machine. */
function isLocalSocket(target: ConnectionTarget): boolean {
  return target.host.startsWith("/")
}

/** The server as the user knows it, such as `localhost:3306`. */
function addressOf(target: ConnectionTarget): string {
  const { host, port } = target
  if (isLocalSocket(target)) {
    return host
  }
  return host.includes(":") ? `[${host}]:${port}` : `${host}:${port}`
}

/**
 * Connects to the server, reads its greeting, and encrypts the connection when `sslMode` asks for it
 * and the server can. The modes mean what they mean for PostgreSQL: `prefer` and `require` accept any
 * certificate, and `require` checks it when `sslRootCert` is set. A Unix socket is never encrypted.
 *
 * Rejects with a `ConnectionError`, or with the error of a server that refuses us at once. The caller
 * destroys the sockets given to `track`, on failure or to give up earlier.
 *
 * @param sslMode replaces the mode of the target.
 * @param check throws when the greeting is not one of a server to go on with. Nothing was sent yet.
 * @param routePort the port that a `Route` gave, to connect to in place of the address of the target.
 */
export async function openSocket(
  target: ConnectionTarget,
  sslMode: SslMode,
  track: (socket: net.Socket) => void,
  check: (greeting: Greeting) => void,
  routePort?: number,
): Promise<OpenSocket> {
  const local = isLocalSocket(target)
  const encrypts = sslMode !== "disable" && !local
  // Read first, so that a wrong path is reported before anything is sent.
  const authorities =
    encrypts && checksCertificate(target.sslRootCert, sslMode) ? readAuthorities(target) : null
  const socket = await dial(target, track, routePort)
  const greeting = readGreeting(await greetingOf(socket, target))
  check(greeting)
  const encrypted = encrypts && offersEncryption(greeting)
  if (encrypts && !encrypted && sslMode !== "prefer") {
    throw new ConnectionError(
      "tls",
      `${addressOf(target)} does not offer encryption, which sslmode=${sslMode} needs. Enable TLS on the server, or choose sslmode=prefer to connect without it.`,
    )
  }
  const settings = encodeSettings(greeting, encrypted, target.database)
  if (!encrypted) {
    const exposure = local ? "local-socket" : "network"
    return { socket, greeting, settings, sequence: 1, encrypted, exposure }
  }
  socket.write(Buffer.concat([packetHeader(settings.length, 1), settings]))
  const secure = await encrypt(socket, target, sslMode, authorities, track)
  const exposure = provesTheServer(target.sslRootCert, sslMode) ? "known-server" : "any-server"
  return { socket: secure, greeting, settings, sequence: 2, encrypted, exposure }
}

function checksCertificate(sslRootCert: string | null, sslMode: SslMode): boolean {
  return (
    sslMode === "verify-ca" ||
    sslMode === "verify-full" ||
    (sslMode === "require" && sslRootCert !== null)
  )
}

/**
 * Whether a certificate that was accepted says which server it is. Without the name of the host, it
 * only does when the user chose its authority: those of the system sign the certificate of anybody.
 */
export function provesTheServer(sslRootCert: string | null, sslMode: SslMode): boolean {
  const isChosen = sslRootCert !== null && sslRootCert !== "system"
  return sslMode === "verify-full" || (isChosen && checksCertificate(sslRootCert, sslMode))
}

/** The certificates of the authorities to trust. */
function readAuthorities(target: ConnectionTarget): string[] {
  const path = target.sslRootCert
  if (path === null || path === "system") {
    return tls.getCACertificates("system")
  }
  let text: string
  try {
    text = readFileSync(path, "utf8")
  } catch {
    throw new ConnectionError(
      "tls",
      `The certificate file ${path} cannot be read. Check the path given as sslrootcert.`,
    )
  }
  if (!text.includes("-----BEGIN CERTIFICATE-----")) {
    throw new ConnectionError(
      "tls",
      `The file ${path} holds no certificate. Give a PEM file as sslrootcert.`,
    )
  }
  return [text]
}

function dial(
  target: ConnectionTarget,
  track: (socket: net.Socket) => void,
  routePort: number | undefined,
): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const local = isLocalSocket(target)
    const routed = routePort !== undefined && !local
    const socket = local
      ? net.connect({ path: target.host })
      : net.connect({
          host: routed ? "127.0.0.1" : target.host,
          port: routePort ?? target.port,
        })
    // Both stay for the life of the socket: an error without a listener would stop the program.
    socket.on("error", (error: Error) =>
      reject(routed ? routeError(target) : dialError(error, target)),
    )
    socket.on("close", () => reject(droppedError(target)))
    socket.once("connect", () => {
      if (!local) {
        socket.setNoDelay(true)
        socket.setKeepAlive(true, keepAliveDelayMs)
      }
      resolve(socket)
    })
    track(socket)
  })
}

/** Reads the first packet, and leaves no listener that would take what TLS has to read. */
function greetingOf(socket: net.Socket, target: ConnectionTarget): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    let received = Buffer.alloc(0)
    socket.once("error", () => reject(droppedError(target)))
    socket.once("close", () => reject(droppedError(target)))
    const listen = () => {
      socket.once("data", (chunk: Buffer) => {
        received = Buffer.concat([received, chunk])
        const length = received.length < 4 ? 0 : received.readUIntLE(0, 3)
        // The server waits for us after its greeting. More bytes were added by someone between us,
        // or the server is not one of MySQL.
        if (length > longestGreeting || (received.length >= 4 && received.length > 4 + length)) {
          reject(strangerError(target))
        } else if (received.length < 4 || received.length < 4 + length) {
          listen()
        } else {
          resolve(received.subarray(4))
        }
      })
    }
    listen()
  })
}

/** Runs the TLS handshake. `authorities` is null to accept any certificate. */
function encrypt(
  socket: net.Socket,
  target: ConnectionTarget,
  sslMode: SslMode,
  authorities: string[] | null,
  track: (socket: net.Socket) => void,
): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const secure = tls.connect({
      socket,
      // Without it, the certificate would be compared with "localhost" when the host is an address.
      host: target.host,
      servername: net.isIP(target.host) === 0 ? target.host : undefined,
      ca: authorities ?? undefined,
      rejectUnauthorized: authorities !== null,
      checkServerIdentity: (host, certificate) =>
        sslMode === "verify-full" ? tls.checkServerIdentity(host, certificate) : undefined,
    })
    secure.on("error", (error: Error) => reject(tlsError(error, target)))
    secure.on("close", () =>
      reject(
        new ConnectionError(
          "tls",
          `${addressOf(target)} closed the connection while it was being encrypted. Check the TLS settings of the server.`,
        ),
      ),
    )
    secure.once("secureConnect", () => resolve(secure))
    track(secure)
  })
}

/** The code of a system or TLS error, such as `ECONNREFUSED`. */
function codeOf(error: Error): string {
  return "code" in error && typeof error.code === "string" ? error.code : ""
}

function dialError(error: Error, target: ConnectionTarget): ConnectionError {
  const address = addressOf(target)
  switch (codeOf(error)) {
    case "ECONNREFUSED":
      return new ConnectionError(
        "unreachable",
        `${address} refused the connection. Check that the server is running there, and the port.`,
      )
    case "ENOENT":
      return new ConnectionError(
        "unreachable",
        `There is no socket at ${address}. Check that the server is running, and the path.`,
      )
    case "ENOTFOUND":
    case "EAI_AGAIN":
      return new ConnectionError(
        "unreachable",
        `The host ${target.host} was not found. Check its name and your network.`,
      )
    case "ETIMEDOUT":
      return timeoutError(target)
    default:
      return new ConnectionError(
        "unreachable",
        `${address} cannot be reached: ${error.message}. Check the host, the port and your network.`,
      )
  }
}

/** The error of a route that closed since it gave its port: the server itself was not reached. */
function routeError(target: ConnectionTarget): ConnectionError {
  return new ConnectionError(
    "unreachable",
    `The tunnel to ${addressOf(target)} closed before it was used. Try again.`,
  )
}

/** The error of a server that did not answer in time. */
export function timeoutError(target: ConnectionTarget): ConnectionError {
  return new ConnectionError(
    "timeout",
    `${addressOf(target)} did not answer in time. Check the host, the port and your network.`,
  )
}

/** The error of a program that does not speak the protocol. */
export function strangerError(target: ConnectionTarget): ConnectionError {
  return new ConnectionError(
    "protocol",
    `${addressOf(target)} did not answer like a MySQL or MariaDB server. Check the host and the port.`,
  )
}

function droppedError(target: ConnectionTarget): ConnectionError {
  return new ConnectionError(
    "unreachable",
    `${addressOf(target)} closed the connection without an answer. Check the host and the port.`,
  )
}

function tlsError(error: Error, target: ConnectionTarget): ConnectionError {
  const address = addressOf(target)
  switch (codeOf(error)) {
    case "ERR_TLS_CERT_ALTNAME_INVALID":
      return new ConnectionError(
        "tls",
        `The certificate of ${address} was made for another host. Connect with a name that is in the certificate.`,
      )
    case "CERT_HAS_EXPIRED":
      return new ConnectionError(
        "tls",
        `The certificate of ${address} has expired. Renew it on the server.`,
      )
    case "DEPTH_ZERO_SELF_SIGNED_CERT":
    case "SELF_SIGNED_CERT_IN_CHAIN":
    case "UNABLE_TO_GET_ISSUER_CERT":
    case "UNABLE_TO_GET_ISSUER_CERT_LOCALLY":
    case "UNABLE_TO_VERIFY_LEAF_SIGNATURE":
      return new ConnectionError(
        "tls",
        `The certificate of ${address} is not signed by an authority you trust. Set sslrootcert to the certificate file of its authority.`,
      )
    default:
      return new ConnectionError(
        "tls",
        `The connection to ${address} could not be encrypted: ${tlsFailure(error)}. Check the TLS settings of the server.`,
      )
  }
}
