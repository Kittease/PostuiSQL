// A route to a server of the tests, which closes and opens again elsewhere as a tunnel does.
import { type AddressInfo, connect, createServer, type Socket } from "node:net"
import { after } from "node:test"
import type { Route } from "../../src/core/connection.ts"

/** The host of a target that only a route can reach: nothing has this name. */
export const hiddenHost = "db.internal.invalid"

/** A route that a test moves. */
export interface Relay {
  readonly route: Route
  /** How many sockets came through it. */
  clients(): number
  /**
   * Ends what goes through it, as a tunnel that closes, and opens it on another port. Resolves once
   * every client has seen it. Returns both ports.
   */
  move(): Promise<readonly [before: number, after: number]>
}

/** One port that leads to the server. */
interface Way {
  readonly port: number
  readonly close: () => Promise<void>
}

/** Opens a route to a port of 127.0.0.1, until the end of the tests. */
export async function relayTo(serverPort: number): Promise<Relay> {
  let count = 0
  let way = await openWay(serverPort, () => {
    count += 1
  })
  after(() => way.close())
  return {
    route: { port: async () => way.port },
    clients: () => count,
    move: async () => {
      const last = way
      // Before the last one closes, so that the system cannot give the same port.
      way = await openWay(serverPort, () => {
        count += 1
      })
      await last.close()
      return [last.port, way.port]
    },
  }
}

function openWay(serverPort: number, onClient: () => void): Promise<Way> {
  const enders: (() => void)[] = []
  const left: Promise<void>[] = []
  const server = createServer((socket: Socket) => {
    onClient()
    const upstream = connect(serverPort, "127.0.0.1")
    // Either side may leave at any time.
    socket.on("error", () => {})
    upstream.on("error", () => {})
    // Not destroyed: the socket then closes once the client has answered by closing its own.
    upstream.on("close", () => socket.end())
    left.push(
      new Promise<void>((resolve) => {
        socket.on("close", () => {
          upstream.destroy()
          resolve()
        })
      }),
    )
    enders.push(() => upstream.destroy())
    // Not `pipe`: it pauses the socket when the upstream closes, and its end is then never read.
    socket.on("data", (chunk: Buffer) => {
      upstream.write(chunk)
    })
    socket.on("end", () => upstream.end())
    upstream.on("data", (chunk: Buffer) => {
      socket.write(chunk)
    })
  })
  const close = async () => {
    server.close()
    for (const end of enders) {
      end()
    }
    await Promise.all(left)
  }
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve({ port: (server.address() as AddressInfo).port, close })
    })
  })
}
