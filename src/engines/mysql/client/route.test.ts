// What a route does before the server is reached. `route.int.test.ts` goes through one.
import assert from "node:assert/strict"
import { after, test } from "node:test"
import { okPacket, startFakeMysql } from "../../../../test/helpers/fake-mysql.ts"
import { hiddenHost, relayTo } from "../../../../test/helpers/relay.ts"
import {
  closedPort,
  listen,
  listenWithBrokenTls,
  mysqlTls,
} from "../../../../test/helpers/servers.ts"
import {
  ConnectionError,
  type ConnectionTarget,
  cancelledError,
  isCancelled,
  type Route,
} from "../../../core/index.ts"
import { openSession, type Session } from "./session.ts"

const target: ConnectionTarget = {
  host: hiddenHost,
  port: 3306,
  database: "shop",
  user: "ada",
  sslMode: "disable",
  sslRootCert: null,
  readOnly: false,
}

const server = await startFakeMysql({ answers: [[okPacket]] })
after(() => server.stop())

function open(route: Route, signal?: AbortSignal): Promise<Session> {
  return openSession(target, "s3cret", { allowCleartextPassword: false, signal, route })
}

test("aborting gives up a route that is opening, and one that opens too late", async () => {
  const first = new AbortController()
  const opening: Route = {
    port: (signal) =>
      new Promise((_resolve, reject) => {
        signal?.addEventListener("abort", () => reject(cancelledError()))
        first.abort()
      }),
  }
  await assert.rejects(open(opening, first.signal), isCancelled)
  const second = new AbortController()
  const late: Route = {
    port: async () => {
      second.abort()
      return server.port
    },
  }
  await assert.rejects(open(late, second.signal), isCancelled)
  assert.equal(server.clients(), 0)
})

test("the reason of a route that does not open is the one that is told", async () => {
  const reason = new ConnectionError("unreachable", "bastion does not answer.")
  await assert.rejects(open({ port: () => Promise.reject(reason) }), reason)
})

test("a route that closed meanwhile is told, rather than a server that refuses", async () => {
  const port = await closedPort()
  await assert.rejects(open({ port: async () => port }), {
    name: "ConnectionError",
    problem: "unreachable",
    message: `The tunnel to ${hiddenHost}:3306 closed before it was used. Try again.`,
  })
})

test("a route that refused the connection says why", async () => {
  const port = await listen((socket) => socket.destroy())
  const reason = new ConnectionError("unreachable", "bastion cannot reach the database.")
  await assert.rejects(open({ port: async () => port, refusal: async () => reason }), reason)
})

test("losing the encryption of prefer is told through a route, with the name of the target", async (t) => {
  const offering = await startFakeMysql({ tls: "server", answers: [[okPacket]] })
  t.after(() => offering.stop())
  const relay = await relayTo(await listenWithBrokenTls(offering.port, mysqlTls))
  const session = await openSession({ ...target, sslMode: "prefer" }, "s3cret", {
    allowCleartextPassword: false,
    route: relay.route,
  })
  assert.equal(session.server.encrypted, false)
  // Both tries went through the route.
  assert.equal(relay.clients(), 2)
  assert.equal(session.warnings.length, 1)
  assert.ok(
    session.warnings[0]?.startsWith(
      `PostuiSQL connected without encryption, which sslmode=require would refuse. The connection to ${hiddenHost}:3306 could not be encrypted: `,
    ),
  )
  await session.close()
})

test("the limit of time of the session starts once the route is open", async (t) => {
  let openRoute = () => {}
  const opened = new Promise<number>((resolve) => {
    openRoute = () => resolve(server.port)
  })
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const connecting = open({ port: () => opened })
  t.mock.timers.tick(25_000)
  openRoute()
  const session = await connecting
  t.mock.timers.reset()
  await session.close()
})
