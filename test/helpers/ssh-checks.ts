// What a connection through a real SSH server does, whatever the engine of the database behind it. The
// tests of each engine call it, with Node and as native executables.
import assert from "node:assert/strict"
import { test } from "node:test"
import {
  type Connection,
  type ConnectionTarget,
  type EngineDriver,
  isCancelled,
  type Row,
  type SslMode,
} from "../../src/core/index.ts"
import { createServerServices } from "../../src/engines/drivers.ts"
import { csvWriter } from "../../src/io/csv.ts"
import { writeAll } from "../../src/io/rows.ts"
import { createTunnelOpener } from "../../src/ssh/opener.ts"
import { systemSsh } from "../../src/ssh/tunnel.ts"
import { connectionErrorOf, errorOf, readValue } from "./connection.ts"
import { startSshServer } from "./ssh-server.ts"

/** A database whose host only exists behind the SSH server. */
export interface HiddenDatabase {
  readonly driver: EngineDriver
  /** How the SSH server reaches it. Its `ssh` is set by the tests. */
  readonly target: ConnectionTarget
  readonly password: string
  /** Gives the name of the database. */
  readonly nameSql: string
  /** Runs for much longer than a test. */
  readonly slowSql: string
}

/** Lets a busy server take longer than the 10 seconds it has otherwise. */
const timeoutMs = 120_000

/** More rows than one page has, for every engine. */
const manyRowsSql =
  "WITH RECURSIVE t(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM t WHERE n < 150) SELECT a.n * 1000 + b.n AS n FROM t AS a CROSS JOIN t AS b"

/** Declares the tests of an engine. */
export async function checkSshSessions(database: HiddenDatabase): Promise<void> {
  const server = await startSshServer()
  const openTunnel = createTunnelOpener({
    command: [server.ssh],
    limitMs: timeoutMs,
    findPort: systemSsh.findPort,
  })
  const { connections, data } = createServerServices([database.driver], openTunnel)
  const { host, port, sslMode } = database.target
  /** A whole literal, as scriptc wants the keys of every target in the same order. */
  const targetOf = (
    ssh: string | undefined,
    at: { host: string; port: number },
    mode: SslMode = sslMode,
  ): ConnectionTarget => ({
    host: at.host,
    port: at.port,
    database: database.target.database,
    user: database.target.user,
    sslMode: mode,
    sslRootCert: null,
    readOnly: false,
    channelBinding: undefined,
    engine: database.target.engine,
    allowCleartextPassword: undefined,
    ssh,
  })
  const behind = (ssh: string) => targetOf(ssh, { host, port })

  /** Runs a statement, and stops another one that runs. */
  const check = async (connection: Connection) => {
    assert.equal(await readValue(connection, database.nameSql), database.target.database)
    assert.ok(
      isCancelled(await errorOf(connection.query(database.slowSql, { timeoutMs: 300 }))),
      "the statement was not stopped",
    )
    assert.equal(await readValue(connection, "SELECT 'usable'"), "usable")
  }

  test("a session and its cancels go through the SSH server, and no ssh is left", async () => {
    const connection = await connections.connect(behind("bastion"), database.password, {
      timeoutMs,
    })
    try {
      assert.equal(connection.target.host, host)
      await check(connection)
      assert.ok(server.running().length > 0)
    } finally {
      await connection.close()
    }
    await server.untilNoneRuns()
  })

  test("an export goes through the SSH server", async () => {
    const connection = await connections.connect(behind("bastion"), database.password, {
      timeoutMs,
    })
    try {
      const source = await data.open(connection, manyRowsSql)
      const exported: Row[] = []
      await source.readAll(async (page) => {
        exported.push(...page)
      })
      await source.close()
      const text = writeAll(csvWriter(["n"]), exported)
      const lines = text.trim().split(/\r?\n/)
      assert.equal(lines.shift(), "n")
      // 1001 to 150150, without those that end above 150.
      const numbers = lines.map(Number).sort((a, b) => a - b)
      assert.equal(new Set(numbers).size, 22_500)
      assert.equal(numbers.length, 22_500)
      assert.equal(numbers.at(-1), 150_150)
    } finally {
      await connection.close()
    }
    await server.untilNoneRuns()
  })

  test("the connection answers again once the SSH server is back", async () => {
    const connection = await connections.connect(behind("bastion"), database.password, {
      timeoutMs,
    })
    try {
      await check(connection)
      server.stop()
      try {
        const error = await connectionErrorOf(readValue(connection, "SELECT 1"))
        assert.notEqual(error.problem, "closed")
        await server.untilNoneRuns()
        const refused = await connectionErrorOf(readValue(connection, "SELECT 1"))
        assert.match(refused.message, /bastion/)
      } finally {
        server.start()
      }
      await check(connection)
      assert.match(connection.warnings.join("\n"), /lost and opened again/)
    } finally {
      await connection.close()
    }
    await server.untilNoneRuns()
  })

  test("a tunnel that is held is shared, and can serve another program", async () => {
    const tunnel = await connections.openTunnel(behind("bastion"))
    assert.ok(tunnel !== null)
    const before = server.running()
    const connection = await connections.connect(behind("bastion"), database.password, {
      timeoutMs,
    })
    assert.deepEqual(server.running(), before)
    await connection.close()
    // It has the port for as long as it is held.
    const local = await tunnel.port()
    const direct = targetOf(undefined, { host: "127.0.0.1", port: local })
    const other = await connections.connect(direct, database.password, { timeoutMs })
    assert.equal(await readValue(other, database.nameSql), database.target.database)
    await other.close()
    await tunnel.close()
    await server.untilNoneRuns()
  })

  test("what the SSH server cannot reach, or may not, is told with its reason", async () => {
    const reasons = [
      { ssh: "bastion", host, port: 1, start: `bastion cannot reach ${host}:1. ` },
      { ssh: "bastion", host: "nowhere.invalid", port, start: "bastion cannot reach nowhere." },
      {
        ssh: "prohibited",
        host,
        port,
        start: `prohibited does not allow tunnels to ${host}:${port}. `,
      },
    ]
    for (const reason of reasons) {
      // Encrypted or not, the client sees the end of the connection at another moment.
      for (const mode of ["disable", "prefer", "require"] as const) {
        const target = targetOf(reason.ssh, { host: reason.host, port: reason.port }, mode)
        const error = await connectionErrorOf(
          connections.connect(target, database.password, { timeoutMs }),
        )
        assert.equal(error.problem, "unreachable")
        assert.ok(error.message.startsWith(reason.start), error.message)
      }
    }
    await server.untilNoneRuns()
  })

  test("the database is not reached without the SSH server", async () => {
    const target = targetOf(undefined, { host, port })
    const error = await connectionErrorOf(
      connections.connect(target, database.password, { timeoutMs }),
    )
    assert.equal(error.problem, "unreachable")
    assert.match(error.message, new RegExp(`\\b${host}\\b`))
  })
}
