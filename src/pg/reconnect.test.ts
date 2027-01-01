import assert from "node:assert/strict"
import { once } from "node:events"
import type { Socket } from "node:net"
import { test } from "node:test"
import { listen, ready, welcome } from "../../test/helpers/servers.ts"
import type { ConnectionTarget } from "../core/connection.ts"
import { ConnectionError, type ConnectionProblem, isCancelled } from "../core/errors.ts"
import { openConnection } from "./reconnect.ts"

function target(port: number): ConnectionTarget {
  return {
    host: "127.0.0.1",
    port,
    database: "shop",
    user: "ada",
    sslMode: "disable",
    sslRootCert: null,
    readOnly: false,
  }
}

function failsWith(problem: ConnectionProblem) {
  return (error: unknown) => error instanceof ConnectionError && error.problem === problem
}

/** Opens a session and answers everything with an empty result. */
function serve(socket: Socket): void {
  socket.once("data", () => {
    socket.write(welcome)
    socket.on("data", () => socket.write(ready))
  })
}

/** A server that treats each connection with the next function, and the last one ever after. */
async function serverOf(...steps: ((socket: Socket) => void)[]) {
  const sockets: Socket[] = []
  const port = await listen((socket) => {
    steps[Math.min(sockets.length, steps.length - 1)]?.(socket)
    sockets.push(socket)
  })
  /** Ends the last session, and waits until the client saw it. */
  const drop = async () => {
    const last = sockets.at(-1)
    assert.ok(last !== undefined)
    const closed = once(last, "close")
    // The client ends its side once it saw the end of this one, and only then is this one closed.
    last.end()
    await closed
  }
  /** Waits until the client has connected `count` times. */
  const connected = async (count: number) => {
    while (sockets.length < count) {
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
  }
  return { port, sockets, drop, connected }
}

test("each call tries once, and the next one tries again", async () => {
  const server = await serverOf(serve, (socket) => socket.destroy(), serve)
  const connection = await openConnection(target(server.port), null)
  await server.drop()
  const together = [connection.query("select 1"), connection.query("select 2")]
  await assert.rejects(together[0] as Promise<unknown>, ConnectionError)
  await assert.rejects(together[1] as Promise<unknown>, ConnectionError)
  assert.equal(server.sockets.length, 2)
  await connection.query("select 1")
  assert.equal(server.sockets.length, 3)
  await connection.close()
})

test("a call that is already cancelled does not connect again", async () => {
  // An attempt that nobody waits for would end the program when it fails.
  const server = await serverOf(serve, (socket) => socket.destroy())
  const connection = await openConnection(target(server.port), null)
  await server.drop()
  await assert.rejects(connection.query("a", { signal: AbortSignal.abort() }), isCancelled)
  await new Promise((resolve) => setTimeout(resolve, 50))
  assert.equal(server.sockets.length, 1)
  await connection.close()
})

test("a signal, cancel and close give up connecting again", async () => {
  const silent = () => {}
  const server = await serverOf(serve, silent, silent, serve)
  const connection = await openConnection(target(server.port), null)
  await server.drop()

  const abort = new AbortController()
  const first = assert.rejects(connection.query("a", { signal: abort.signal }), isCancelled)
  const second = assert.rejects(connection.query("b"), isCancelled)
  await server.connected(2)
  abort.abort()
  await first
  await connection.cancel()
  await second
  assert.equal(server.sockets.length, 2)

  const third = assert.rejects(connection.query("c"))
  await server.connected(3)
  await connection.close()
  await third
  assert.equal(connection.closed, true)
  await assert.rejects(connection.query("d"), failsWith("closed"))
  assert.equal(server.sockets.length, 3)
})
