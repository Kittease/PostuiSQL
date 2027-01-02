// What a route does before the server is reached. `route.int.test.ts` goes through one.
import assert from "node:assert/strict"
import { test } from "node:test"
import { sent } from "../../test/helpers/connection.ts"
import { hiddenHost, relayTo } from "../../test/helpers/relay.ts"
import {
  closedPort,
  listen,
  listenWithBrokenTls,
  postgresqlTls,
  ready,
  welcomeWithKey,
} from "../../test/helpers/servers.ts"
import type { ConnectionTarget, Route } from "../core/connection.ts"
import { ConnectionError, cancelledError, isCancelled } from "../core/errors.ts"
import { connect } from "./connection.ts"
import { openConnection } from "./reconnect.ts"

const target: ConnectionTarget = {
  host: hiddenHost,
  port: 5432,
  database: "shop",
  user: "ada",
  sslMode: "disable",
  sslRootCert: null,
  readOnly: false,
}

/** A route that stays closed, and rejects once it is aborted as a tunnel does. */
function closedUntilAborted(onAsked: () => void): Route {
  return {
    port: (signal) =>
      new Promise((_resolve, reject) => {
        signal?.addEventListener("abort", () => reject(cancelledError()))
        onAsked()
      }),
  }
}

/** A server that lets everybody in, and never ends a statement. */
function welcoming(onClient: () => void = () => {}): Promise<number> {
  return listen((socket) => {
    onClient()
    socket.once("data", () => {
      socket.write(welcomeWithKey)
      socket.once("data", () => socket.write(ready))
    })
  })
}

test("the limit of time of the session starts once the route is open", async (t) => {
  const port = await welcoming()
  let open = () => {}
  const opened = new Promise<number>((resolve) => {
    open = () => resolve(port)
  })
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const connecting = connect(target, null, { route: { port: () => opened } })
  t.mock.timers.tick(25_000)
  open()
  const connection = await connecting
  t.mock.timers.reset()
  await connection.close()
})

test("aborting gives up a route that is opening", async () => {
  const abort = new AbortController()
  const route = closedUntilAborted(() => abort.abort())
  await assert.rejects(connect(target, null, { route, signal: abort.signal }), isCancelled)
})

test("no server is reached when the route opens too late", async () => {
  let clients = 0
  const port = await welcoming(() => {
    clients += 1
  })
  const abort = new AbortController()
  const route: Route = {
    port: async () => {
      abort.abort()
      return port
    },
  }
  await assert.rejects(connect(target, null, { route, signal: abort.signal }), isCancelled)
  assert.equal(clients, 0)
})

test("the reason of a route that does not open is the one that is told", async () => {
  const reason = new ConnectionError("unreachable", "bastion does not answer.")
  const route: Route = { port: () => Promise.reject(reason) }
  await assert.rejects(connect(target, null, { route }), reason)
})

test("a route that closed meanwhile is told, rather than a server that refuses", async () => {
  const port = await closedPort()
  await assert.rejects(connect(target, null, { route: { port: async () => port } }), {
    name: "ConnectionError",
    problem: "unreachable",
    message: `The tunnel to ${hiddenHost}:5432 closed before it was used. Try again.`,
  })
})

test("a route that refused the connection says why", async () => {
  const port = await listen((socket) => socket.destroy())
  const reason = new ConnectionError("unreachable", "bastion cannot reach the database.")
  const route: Route = { port: async () => port, refusal: async () => reason }
  for (const sslMode of ["disable", "prefer", "require"] as const) {
    await assert.rejects(connect({ ...target, sslMode }, null, { route }), reason)
  }
})

test("a connection gives its route back once its session is closed", async () => {
  const events: string[] = []
  const port = await listen((socket) => {
    socket.on("close", () => events.push("session closed"))
    socket.once("data", () => {
      socket.write(welcomeWithKey)
      socket.once("data", () => socket.write(ready))
    })
  })
  const route: Route = {
    port: async () => port,
    close: async () => {
      events.push("route closed")
    },
  }
  const connection = await openConnection(target, null, { route })
  assert.deepEqual(events, [])
  await connection.close()
  assert.deepEqual(events.toSorted(), ["route closed", "session closed"])

  // Whoever gave it does it when there is no connection.
  const reason = new ConnectionError("unreachable", "bastion does not answer.")
  const refusing: Route = { port: () => Promise.reject(reason), close: () => assert.fail() }
  await assert.rejects(openConnection(target, null, { route: refusing }), reason)
})

test("losing the encryption of prefer is told through a route, with the name of the target", async () => {
  const relay = await relayTo(await listenWithBrokenTls(await welcoming(), postgresqlTls))
  const prefer: ConnectionTarget = { ...target, sslMode: "prefer" }
  const connection = await connect(prefer, null, { route: relay.route })
  assert.equal(connection.server.encrypted, false)
  // Both tries went through the route.
  assert.equal(relay.clients(), 2)
  assert.equal(connection.warnings.length, 1)
  assert.ok(
    connection.warnings[0]?.startsWith(
      `PostuiSQL connected without encryption, which sslmode=require would refuse. The connection to ${hiddenHost}:5432 could not be encrypted: `,
    ),
  )
  await connection.close()
})

test("a cancel gives up its route when the session ends", async () => {
  const port = await welcoming()
  let asked = () => {}
  const cancelling = new Promise<void>((resolve) => {
    asked = resolve
  })
  let signal: AbortSignal | undefined
  const closed = closedUntilAborted(() => asked())
  let isFirst = true
  const route: Route = {
    port: (given) => {
      if (isFirst) {
        isFirst = false
        return Promise.resolve(port)
      }
      signal = given
      return closed.port(given)
    },
  }
  const connection = await connect(target, null, { route })
  const running = assert.rejects(connection.query("select 1"), ConnectionError)
  await sent()
  const cancelled = connection.cancel()
  await cancelling
  assert.equal(signal?.aborted, false)
  await connection.close()
  await running
  await cancelled
  assert.equal(signal?.aborted, true)
})
