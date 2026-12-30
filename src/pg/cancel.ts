import type { ConnectionTarget } from "../core/connection.ts"
import { ConnectionError } from "../core/errors.ts"
import type { BackendKey } from "./channel.ts"
import { encodeCancelRequest } from "./protocol/encode.ts"
import { openSocket, SocketList, timeoutError } from "./socket.ts"

/** How long the server has to take the request. */
const deliveryMs = 5000

/** A request to cancel, which can reach the server until it is settled. */
export interface CancelRequest {
  /**
   * Resolves when the server has passed it on, whether or not something was running. Rejects with
   * a `ConnectionError` when the server cannot be reached, or takes too long.
   */
  readonly delivered: Promise<void>
  /**
   * Settles when the server can no longer receive it. A request that took too long may still be on
   * its way, and would stop whatever the session runs when it arrives.
   */
  readonly settled: Promise<void>
}

/**
 * Asks the server to cancel what the session of `key` is running, through a connection of its own
 * as the protocol wants.
 *
 * @param encrypted whether that session is encrypted: the key is then never sent in clear text.
 * @param sessionGone settles when that session is over, and has nothing left to cancel.
 */
export function sendCancelRequest(
  target: ConnectionTarget,
  encrypted: boolean,
  key: BackendKey,
  sessionGone: Promise<void>,
): CancelRequest {
  const sockets = new SocketList()
  let sent = false
  let settle = () => {}
  const settled = new Promise<void>((resolve) => {
    settle = resolve
  })
  const delivered = new Promise<void>((resolve, reject) => {
    const end = () => {
      clearTimeout(timer)
      sockets.destroy()
      settle()
    }
    const timer = setTimeout(() => {
      reject(undelivered(timeoutError(target)))
      // Closing the socket would not take back what was written to it.
      if (!sent) {
        end()
      }
    }, deliveryMs)
    const beforeSending = () => {
      sent = true
    }
    deliver(target, encrypted, key, sockets, beforeSending).then(
      () => {
        resolve()
        end()
      },
      (error: unknown) => {
        reject(undelivered(error))
        end()
      },
    )
    void sessionGone.then(() => {
      resolve()
      end()
    })
  })
  return { delivered, settled }
}

function undelivered(error: unknown): unknown {
  if (!(error instanceof ConnectionError)) {
    return error
  }
  return new ConnectionError(
    error.problem,
    `The statement could not be cancelled and may still be running. ${error.message}`,
  )
}

/** Resolves when the server closes the connection, which it does once the session was told. */
async function deliver(
  target: ConnectionTarget,
  encrypted: boolean,
  key: BackendKey,
  sockets: SocketList,
  beforeSending: () => void,
): Promise<void> {
  const opened = await openSocket(target, encrypted ? target.sslMode : "disable", (socket) =>
    sockets.add(socket),
  )
  if (encrypted && !opened.encrypted) {
    throw new ConnectionError(
      "tls",
      "The server no longer offers encryption. Check its TLS settings.",
    )
  }
  if (sockets.destroyed) {
    return
  }
  await new Promise<void>((resolve) => {
    opened.socket.once("close", () => resolve())
    opened.socket.resume()
    beforeSending()
    opened.socket.write(encodeCancelRequest(key.processId, key.secretKey))
  })
}
