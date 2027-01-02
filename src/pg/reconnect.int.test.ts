// `test/connection-native.int.test.ts` runs this file again as a native executable.
import assert from "node:assert/strict"
import { test } from "node:test"
import {
  connectionErrorOf,
  connectionsTo,
  patient,
  pgErrorOf,
  readValue,
  same,
} from "../../test/helpers/connection.ts"
import { createTestDatabase, otherSessions } from "../../test/helpers/db.ts"
import type { Connection, ConnectionTarget } from "../core/connection.ts"
import type { ConnectOptions } from "./connection.ts"
import { openConnection } from "./reconnect.ts"

const db = createTestDatabase()
db.psql("CREATE TABLE notes (id int)")
const { targetWith } = connectionsTo(db)

async function withLasting(
  target: ConnectionTarget,
  use: (connection: Connection) => Promise<void>,
  options: ConnectOptions = {},
): Promise<void> {
  const connection = await openConnection(target, target.user, { ...patient, ...options })
  try {
    await use(connection)
  } finally {
    await connection.close()
  }
}

/** Ends the session on the server, and waits until it is gone. Returns its process. */
async function kill(connection: Connection): Promise<string> {
  const pid = (await readValue(connection, "SELECT pg_backend_pid()")) ?? ""
  killProcess(pid)
  return pid
}

function killProcess(pid: string): void {
  assert.equal(db.psql(`SELECT pg_terminate_backend(${pid}, 5000)`), "t")
}

/** How many sessions of ours the database has. */
function sessions(): string {
  return db.psql(`SELECT count(*) FROM ${otherSessions} AND application_name = 'postuisql'`)
}

test("pg_stat_activity shows the name of the program", async () => {
  await withLasting(targetWith(), async (connection) => {
    const pid = await readValue(connection, "SELECT pg_backend_pid()")
    const name = db.psql(`SELECT application_name FROM pg_stat_activity WHERE pid = ${pid}`)
    assert.equal(name, "postuisql")
  })
})

test("the number of the session is the one of the server, also after a drop", async () => {
  await withLasting(targetWith(), async (connection) => {
    const first = await kill(connection)
    assert.equal(String(connection.sessionId), first)
    const second = await readValue(connection, "SELECT pg_backend_pid()")
    assert.notEqual(second, first)
    assert.equal(String(connection.sessionId), second)
  })
})

test("the next call after a drop connects again, once, whatever the call", async () => {
  await withLasting(targetWith(), async (connection) => {
    same(connection.warnings, [])
    const calls: (() => Promise<unknown>)[] = [
      () => connection.query("SELECT 1"),
      () => connection.execute("SELECT $1::int", ["1"]),
      async () => (await connection.openPortal("SELECT 1", [])).close(),
      () => connection.transaction((transaction) => transaction.query("SELECT 1")),
      // Calls made together share the new session.
      () => Promise.all([connection.query("SELECT 1"), connection.query("SELECT 2")]),
    ]
    for (const call of calls) {
      const before = await kill(connection)
      assert.equal(connection.closed, false)
      await call()
      assert.equal(sessions(), "1")
      const after = await readValue(connection, "SELECT pg_backend_pid()")
      assert.notEqual(after, before)
      assert.equal(connection.warnings.length, 1)
      assert.match(connection.warnings[0] ?? "", /lost and opened again.*SET/)
    }
  })
})

test("the settings of the session are applied again", async () => {
  const options = { statementTimeoutMs: 12_000, serverOptions: "-c search_path=audit" }
  await withLasting(
    targetWith({ readOnly: true }),
    async (connection) => {
      const read = () =>
        connection.query(
          "SHOW application_name; SHOW statement_timeout; SHOW search_path; SHOW DateStyle; SHOW default_transaction_read_only; SHOW synchronize_seqscans",
        )
      const values = (await read()).map(({ rows }) => rows[0]?.[0] ?? "")
      same(values, ["postuisql", "12s", "audit", "ISO, MDY", "on", "off"])
      await kill(connection)
      same(
        (await read()).map(({ rows }) => rows[0]?.[0] ?? ""),
        values,
      )
      await kill(connection)
      assert.equal((await pgErrorOf(connection.query("DELETE FROM public.notes"))).code, "25006")
      assert.ok(connection.types.length > 0)
    },
    options,
  )
})

test("a statement that was running is not sent again", async () => {
  await withLasting(targetWith(), async (connection) => {
    const pid = (await readValue(connection, "SELECT pg_backend_pid()")) ?? ""
    const running = connectionErrorOf(
      connection.query("INSERT INTO notes VALUES (1); SELECT pg_sleep(30)"),
    )
    const waiting = connectionErrorOf(connection.query("INSERT INTO notes VALUES (2)"))
    // Let it reach the server.
    await new Promise<void>((resolve) => setTimeout(() => resolve(), 200))
    killProcess(pid)
    const error = await running
    assert.equal(error.problem, "lost")
    assert.match(error.message, /due to administrator command\. Try again\.$/)
    assert.equal((await waiting).problem, "lost")
    assert.equal(await readValue(connection, "SELECT count(*) FROM notes"), "0")
  })
})

test("a transaction that is lost is told before anything else runs", async () => {
  await withLasting(targetWith(), async (connection) => {
    await connection.query("BEGIN; INSERT INTO notes VALUES (1)")
    await kill(connection)
    const insert = () => connection.query("INSERT INTO notes VALUES (2)")
    const [first, second] = [connectionErrorOf(insert()), connectionErrorOf(insert())]
    assert.match((await first).message, /The transaction that was open is rolled back\. Try again/)
    assert.equal((await second).problem, "lost")
    assert.equal(connection.transactionState, "idle")
    assert.equal(await readValue(connection, "SELECT count(*) FROM notes"), "0")

    await connection.query("BEGIN")
    const pid = (await readValue(connection, "SELECT pg_backend_pid()")) ?? ""
    const running = connectionErrorOf(connection.query("SELECT pg_sleep(30)"))
    await new Promise<void>((resolve) => setTimeout(() => resolve(), 200))
    killProcess(pid)
    assert.match((await running).message, /rolled back, unless it was being committed/)
    // It was told already.
    assert.equal(await readValue(connection, "SELECT 1"), "1")
  })
})

test("a connection that was closed stays closed", async () => {
  await withLasting(targetWith(), async (connection) => {
    await kill(connection)
    await connection.close()
    assert.equal(connection.closed, true)
    assert.equal((await connectionErrorOf(connection.query("SELECT 1"))).problem, "closed")
    assert.equal(sessions(), "0")
  })
})
