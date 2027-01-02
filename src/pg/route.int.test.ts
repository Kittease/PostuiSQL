// A server that only a route can reach. `test/connection-native.int.test.ts` runs this file again as a
// native executable.
import assert from "node:assert/strict"
import { test } from "node:test"
import {
  connectionErrorOf,
  connectionsTo,
  errorOf,
  patient,
  readValue,
  same,
} from "../../test/helpers/connection.ts"
import { createTestDatabase } from "../../test/helpers/db.ts"
import { hiddenHost, type Relay, relayTo } from "../../test/helpers/relay.ts"
import { certificate, closedPort, listenWithTls } from "../../test/helpers/servers.ts"
import type { Connection, ConnectionTarget } from "../core/connection.ts"
import { isCancelled } from "../core/errors.ts"
import { openConnection } from "./reconnect.ts"

const db = createTestDatabase()
const { targetWith } = connectionsTo(db)

async function throughRelay(
  target: ConnectionTarget,
  relay: Relay,
  use: (connection: Connection) => Promise<void>,
): Promise<void> {
  const connection = await openConnection(target, target.user, { ...patient, route: relay.route })
  try {
    await use(connection)
  } finally {
    await connection.close()
  }
}

/** Runs a statement, stops another one, then does both again once the route has moved. */
async function checkSession(connection: Connection, relay: Relay): Promise<void> {
  const check = async () => {
    assert.equal(await readValue(connection, "SELECT current_database()"), db.name)
    const before = relay.clients()
    const slow = connection.query("SELECT pg_sleep(30)", { timeoutMs: 100 })
    assert.ok(isCancelled(await errorOf(slow)))
    assert.ok(relay.clients() > before)
    assert.equal(await readValue(connection, "SELECT 'usable'"), "usable")
  }
  await check()
  same(connection.warnings, [])
  const [first, second] = await relay.move()
  assert.notEqual(first, second)
  await check()
  assert.match(connection.warnings.join("\n"), /lost and opened again/)
}

test("a session, its cancels and its reconnection use the route of the moment", async () => {
  const relay = await relayTo(targetWith().port)
  for (const sslMode of ["disable", "prefer"] as const) {
    const target = targetWith({ host: hiddenHost, port: 1, sslMode })
    await throughRelay(target, relay, async (connection) => {
      assert.equal(connection.target.host, hiddenHost)
      await checkSession(connection, relay)
    })
  }
})

test("verify-full checks the name of the target, not where the route starts", async () => {
  const relay = await relayTo(await listenWithTls(targetWith().port))
  const sslRootCert = certificate("ca")
  // The certificate is for localhost, where nothing listens on this port.
  const port = await closedPort()
  const right = targetWith({ host: "localhost", port, sslMode: "verify-full", sslRootCert })
  await throughRelay(right, relay, async (connection) => {
    assert.equal(connection.server.encrypted, true)
    await checkSession(connection, relay)
  })
  for (const host of [hiddenHost, "127.0.0.1"]) {
    const wrong = targetWith({ host, port, sslMode: "verify-full", sslRootCert })
    const error = await connectionErrorOf(throughRelay(wrong, relay, async () => {}))
    assert.equal(error.problem, "tls")
    assert.ok(error.message.startsWith(`The certificate of ${host}:${port} was made for another`))
  }
})
