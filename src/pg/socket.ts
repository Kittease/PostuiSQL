// Opens the socket a session runs on: TCP or a Unix socket, encrypted as `sslMode` asks.
import { readFileSync } from "node:fs"
import * as net from "node:net"
import * as tls from "node:tls"
import type { ConnectionTarget, SslMode } from "../core/connection.ts"
import { ConnectionError } from "../core/errors.ts"
import { tlsFailure } from "../core/unencrypted.ts"
import { encodeSslRequest } from "./protocol/encode.ts"

/** Time without traffic after which the system checks that the server is still there. */
const keepAliveDelayMs = 30_000

/** A socket ready for the startup message. */
export interface OpenSocket {
  readonly socket: net.Socket
  readonly encrypted: boolean
  /** The certificate that the server presented, in DER. Null without encryption. */
  readonly certificate: Buffer | null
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

/** Whether the host is the directory of a Unix socket, which stays on this machine. */
export function isLocalSocket(target: ConnectionTarget): boolean {
  return target.host.startsWith("/")
}

/** The server as the user knows it, such as `localhost:5432`. */
export function addressOf(target: ConnectionTarget): string {
  const { host, port } = target
  if (isLocalSocket(target)) {
    return `${host}/.s.PGSQL.${port}`
  }
  return host.includes(":") ? `[${host}]:${port}` : `${host}:${port}`
}

/**
 * Connects to the server and encrypts the connection when `sslMode` asks for it and the server
 * can. The modes mean what they mean for libpq, so `prefer` and `require` accept any certificate;
 * `require` checks it when `sslRootCert` is set. A Unix socket is never encrypted.
 *
 * Rejects with a `ConnectionError`. The caller destroys the sockets given to `track`, on failure
 * or to give up earlier.
 *
 * @param sslMode replaces the mode of the target.
 * @param routePort the port that a `Route` gave, to connect to in place of the address of the target.
 */
export async function openSocket(
  target: ConnectionTarget,
  sslMode: SslMode,
  track: (socket: net.Socket) => void,
  routePort?: number,
): Promise<OpenSocket> {
  const encrypts = sslMode !== "disable" && !isLocalSocket(target)
  // Read first, so that a wrong path is reported before anything is sent.
  const authorities =
    encrypts && checksCertificate(target, sslMode) ? readAuthorities(target) : null
  const socket = await dial(target, track, routePort)
  if (!encrypts) {
    return { socket, encrypted: false, certificate: null }
  }
  if (await offersEncryption(socket, target)) {
    return encrypt(socket, target, sslMode, authorities, track)
  }
  if (sslMode === "prefer") {
    return { socket, encrypted: false, certificate: null }
  }
  throw new ConnectionError(
    "tls",
    `${addressOf(target)} does not offer encryption, which sslmode=${sslMode} needs. Enable TLS on the server, or choose sslmode=prefer to connect without it.`,
  )
}

function checksCertificate(target: ConnectionTarget, sslMode: SslMode): boolean {
  return (
    sslMode === "verify-ca" ||
    sslMode === "verify-full" ||
    (sslMode === "require" && target.sslRootCert !== null)
  )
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
      ? net.connect({ path: addressOf(target) })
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

/** Asks the server whether it can encrypt the connection. */
function offersEncryption(socket: net.Socket, target: ConnectionTarget): Promise<boolean> {
  return new Promise((resolve, reject) => {
    socket.once("error", () => reject(droppedError(target)))
    socket.once("close", () => reject(droppedError(target)))
    socket.once("data", (chunk: Buffer) => {
      const answer = chunk.toString("latin1")
      if (answer === "S" || answer === "N") {
        resolve(answer === "S")
        return
      }
      // More bytes than the answer were not encrypted, whatever they pretend: someone between us
      // and the server may have added them.
      reject(
        new ConnectionError(
          "protocol",
          `${addressOf(target)} did not answer like a PostgreSQL server. Check the host and the port.`,
        ),
      )
    })
    socket.write(encodeSslRequest())
  })
}

/** Runs the TLS handshake. `authorities` is null to accept any certificate. */
function encrypt(
  socket: net.Socket,
  target: ConnectionTarget,
  sslMode: SslMode,
  authorities: string[] | null,
  track: (socket: net.Socket) => void,
): Promise<OpenSocket> {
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
    secure.once("secureConnect", () =>
      resolve({
        socket: secure,
        encrypted: true,
        certificate: secure.getPeerCertificate().raw ?? null,
      }),
    )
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
        `${address} refused the connection. Check that PostgreSQL is running there, and the port.`,
      )
    case "ENOENT":
      return new ConnectionError(
        "unreachable",
        `There is no PostgreSQL socket at ${address}. Check that the server is running, the directory and the port.`,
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
