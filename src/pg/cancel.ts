import type { ConnectionTarget } from "../core/connection.ts"
import { ConnectionError } from "../core/errors.ts"
import type { BackendKey } from "./channel.ts"
import { encodeCancelRequest } from "./protocol/encode.ts"
import { openSocket, SocketList, timeoutError } from "./socket.ts"

/** How long the server has to take the request. */
const deliveryMs = 5000

/**
 * Asks the server to cancel what the session of `key` is running, through a connection of its own
 * as the protocol wants. Resolves when the server has passed it on, whether or not something was
 * running. Rejects with a `ConnectionError` when the server cannot be reached.
 *
 * @param encrypted whether that session is encrypted: the key is then never sent in clear text.
 */
export async function sendCancelRequest(
  target: ConnectionTarget,
  encrypted: boolean,
  key: BackendKey,
): Promise<void> {
  const sockets = new SocketList()
  let stopTimer = () => {}
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(timeoutError(target)), deliveryMs)
      stopTimer = () => clearTimeout(timer)
      deliver(target, encrypted, key, sockets).then(resolve, reject)
    })
  } catch (error) {
    if (error instanceof ConnectionError) {
      throw new ConnectionError(
        error.problem,
        `The statement could not be cancelled and may still be running. ${error.message}`,
      )
    }
    throw error
  } finally {
    stopTimer()
    sockets.destroy()
  }
}

async function deliver(
  target: ConnectionTarget,
  encrypted: boolean,
  key: BackendKey,
  sockets: SocketList,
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
  await new Promise<void>((resolve) => {
    // The server says nothing: it closes the connection once the session was told.
    opened.socket.once("close", () => resolve())
    opened.socket.resume()
    opened.socket.write(encodeCancelRequest(key.processId, key.secretKey))
  })
}
