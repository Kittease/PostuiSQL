// Servers of MySQL and MariaDB that only a route can reach.
import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { connectionErrorOf, errorOf, readValue } from "../../../../test/helpers/connection.ts"
import {
  type LoginServer,
  onEach,
  rootPassword,
  useLoginServers,
} from "../../../../test/helpers/login-servers.ts"
import { hiddenHost, type Relay, relayTo } from "../../../../test/helpers/relay.ts"
import { certificate, closedPort } from "../../../../test/helpers/servers.ts"
import {
  type Connection,
  type ConnectionTarget,
  isCancelled,
  type SslMode,
} from "../../../core/index.ts"
import { mariadbDialect } from "../../mariadb/dialect.ts"
import { mysqlDialect } from "../dialect.ts"
import { openConnection } from "./connection.ts"

function targetOf(host: string, port: number, sslMode: SslMode): ConnectionTarget {
  return {
    host,
    port,
    database: "shop",
    user: "root",
    sslMode,
    sslRootCert: sslMode === "verify-full" ? certificate("ca") : null,
    readOnly: false,
  }
}

async function throughRelay(
  server: LoginServer,
  target: ConnectionTarget,
  relay: Relay,
  use: (connection: Connection) => Promise<void>,
): Promise<void> {
  const connection = await openConnection(target, rootPassword, {
    dialect: server.version.isMariaDb ? mariadbDialect : mysqlDialect,
    allowCleartextPassword: true,
    timeoutMs: 120_000,
    route: relay.route,
  })
  try {
    await use(connection)
  } finally {
    await connection.close()
  }
}

/** Runs a statement, stops another one, then does both again once the route has moved. */
async function checkSession(connection: Connection, relay: Relay): Promise<void> {
  const check = async () => {
    assert.equal(await readValue(connection, "SELECT DATABASE()"), "shop")
    const before = relay.clients()
    const slow = connection.query("SELECT SLEEP(30)", { timeoutMs: 100 })
    assert.ok(isCancelled(await errorOf(slow)))
    assert.ok(relay.clients() > before)
    assert.equal(await readValue(connection, "SELECT 'usable'"), "usable")
  }
  await check()
  assert.doesNotMatch(connection.warnings.join("\n"), /opened again/)
  const [first, second] = await relay.move()
  assert.notEqual(first, second)
  await check()
  assert.match(connection.warnings.join("\n"), /lost and opened again/)
}

describe("a route to MySQL and MariaDB", () => {
  const servers = useLoginServers((server) => {
    server.run("CREATE DATABASE shop")
  })

  test("a session, its cancels and its reconnection use the route of the moment", async () => {
    await onEach(servers, async (server) => {
      const relay = await relayTo(server.port)
      await throughRelay(server, targetOf(hiddenHost, 1, "require"), relay, async (connection) => {
        assert.equal(connection.target.host, hiddenHost)
        await checkSession(connection, relay)
      })
    })
  })

  test("verify-full checks the name of the target, not where the route starts", async () => {
    await onEach(servers, async (server) => {
      const relay = await relayTo(server.port)
      // The certificate is for localhost, where nothing listens on this port.
      const port = await closedPort()
      const right = targetOf("localhost", port, "verify-full")
      await throughRelay(server, right, relay, async (connection) => {
        assert.equal(connection.server.encrypted, true)
        await checkSession(connection, relay)
      })
      for (const host of [hiddenHost, "127.0.0.1"]) {
        const wrong = targetOf(host, port, "verify-full")
        const error = await connectionErrorOf(throughRelay(server, wrong, relay, async () => {}))
        assert.equal(error.problem, "tls")
        assert.ok(
          error.message.startsWith(`The certificate of ${host}:${port} was made for another`),
        )
      }
    })
  })
})
