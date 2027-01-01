// Gives up connections around the end of their TLS handshake, where Node crashed when the socket below
// was destroyed before the one of TLS. Native programs use it too: it imports nothing of the test
// runner.
import type { Socket } from "node:net"
import { isCancelled, RefusedError } from "../../src/core/errors.ts"

/** How many connections are given up in each way. Without the right order, the first one crashed. */
const attempts = 50

/** How a client is made to give up. Each function rejects, unless it says otherwise. */
export interface GivenUp {
  /** Opens an encrypted socket, and resolves with what destroys all it opened. */
  readonly openSocket: () => Promise<() => void>
  /** Connects with a name of user that is refused when the login starts, once encrypted. */
  readonly refuse: () => Promise<unknown>
  /** Connects to a server that never ends the login. */
  readonly connect: (signal: AbortSignal) => Promise<unknown>
}

/** What `giveUp` prints when nothing crashed. */
export const allGivenUp: readonly string[] = [
  `destroyed as the handshake ends: ${attempts}`,
  `refused as the login starts: ${attempts}`,
  `cancelled, a little later each time: ${attempts}`,
]

/** Keeps what destroys the sockets that `openSocket` opens, if it is given up later. */
export type Track = (socket: Socket) => void

/** Gives up connections one after the other, and prints how many ended as they should. */
export async function giveUp(client: GivenUp): Promise<void> {
  let destroyed = 0
  for (let index = 0; index < attempts; index += 1) {
    const destroy = await client.openSocket()
    // Nothing may be awaited here: what follows still runs inside of the callback of TLS.
    destroy()
    destroyed += 1
    await turns(1)
  }
  console.log(`destroyed as the handshake ends: ${destroyed}`)

  let refused = 0
  for (let index = 0; index < attempts; index += 1) {
    const error = await errorOf(client.refuse())
    refused += error instanceof RefusedError ? 1 : 0
  }
  console.log(`refused as the login starts: ${refused}`)

  let cancelled = 0
  for (let index = 0; index < attempts; index += 1) {
    const abort = new AbortController()
    const ended = errorOf(client.connect(abort.signal))
    await turns(index)
    abort.abort()
    cancelled += isCancelled(await ended) ? 1 : 0
  }
  console.log(`cancelled, a little later each time: ${cancelled}`)
}

/** Waits until the event loop has gone round this many times. */
async function turns(count: number): Promise<void> {
  for (let index = 0; index < count; index += 1) {
    await new Promise<void>((resolve) => setImmediate(() => resolve()))
  }
}

async function errorOf(running: Promise<unknown>): Promise<unknown> {
  try {
    await running
  } catch (error) {
    return error
  }
  return null
}
