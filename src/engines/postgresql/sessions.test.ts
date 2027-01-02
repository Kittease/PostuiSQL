// What a test cannot bring about on a real server: its own processes, a prepared transaction, a
// session that is not tracked. The rest is in `sessions.int.test.ts`.
import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { createShopDatabase, FakeConnection } from "../../core/fakes/index.ts"
import { RefusedError, type ServerSession, type SessionList, type Value } from "../../core/index.ts"
import { postgresqlSessions } from "./sessions.ts"

const started = "2027-01-01 12:50:07.412000+00"
const asked = "2027-01-01 15:04:00.000001+00"

function connect(readOnly = false): FakeConnection {
  return new FakeConnection(createShopDatabase(), {
    host: "localhost",
    port: 5432,
    database: "shop",
    user: "postgres",
    sslMode: "prefer",
    sslRootCert: null,
    readOnly,
  })
}

/** A row of the server, for a program that runs a statement, with some of its values replaced. */
function row(changes: Readonly<Record<string, Value>>): Value[] {
  const values: Record<string, Value> = {
    pid: "8165",
    backend_start: started,
    backend_type: "client backend",
    usename: "app_rw",
    datname: "shop",
    application_name: "checkout-api",
    client_addr: "10.0.4.17",
    state: "active",
    in_state: "12.9",
    in_transaction: "12.95",
    lockers: null,
    query: "UPDATE orders SET status = 'paid'",
    query_start: asked,
    ...changes,
  }
  return Object.values(values)
}

/** The list when the server answers these rows. */
async function listOf(...rows: Value[][]): Promise<SessionList> {
  const connection = connect()
  // The fake does not know the statement: this tells its text.
  await assert.rejects(postgresqlSessions.list(connection, {}))
  connection.database.respond(connection.statements[0] ?? "", { rows })
  return postgresqlSessions.list(connection, {})
}

async function sessionOf(changes: Readonly<Record<string, Value>>): Promise<ServerSession> {
  const [session] = (await listOf(row(changes))).sessions
  assert.ok(session !== undefined)
  return session
}

describe("the list", () => {
  test("has every field of a session", async () => {
    assert.deepEqual(await listOf(row({ lockers: "8151,8151,8170" })), {
      sessions: [
        {
          id: 8165,
          startedAt: started,
          origin: "client",
          user: "app_rw",
          database: "shop",
          application: "checkout-api",
          client: "10.0.4.17",
          state: "waiting",
          stateSeconds: 12,
          transactionSeconds: 12,
          blockedBy: [8151, 8170],
          statement: "UPDATE orders SET status = 'paid'",
          statementId: asked,
        },
      ],
      missing: null,
    })
  })

  test("a lock that was just given is not waited for, and a prepared transaction is no session", async () => {
    const given = await sessionOf({ lockers: "" })
    assert.deepEqual([given.state, given.blockedBy], ["running", []])
    const prepared = await sessionOf({ lockers: "0" })
    assert.deepEqual([prepared.state, prepared.blockedBy], ["waiting", []])
  })

  test("the processes of the server are told from the programs", async () => {
    const none = { application_name: "", client_addr: null, usename: null, datname: null }
    const checkpointer = await sessionOf({
      ...none,
      backend_type: "checkpointer",
      state: null,
      in_state: null,
      in_transaction: null,
      query: "",
      query_start: null,
    })
    assert.deepEqual(
      [checkpointer.origin, checkpointer.application, checkpointer.state, checkpointer.statement],
      ["server", "checkpointer", "idle", null],
    )
    const vacuum = await sessionOf({
      ...none,
      datname: "shop",
      backend_type: "autovacuum worker",
      query: "autovacuum: VACUUM audit.events",
    })
    assert.deepEqual(
      [vacuum.origin, vacuum.application, vacuum.state],
      ["server-task", "autovacuum worker", "running"],
    )
    // The server does not even tell the type of a process to who has no right to see it.
    const hidden = { backend_start: null, backend_type: null, state: null }
    assert.equal((await sessionOf({ ...hidden, datname: null })).origin, "server")
    assert.equal((await sessionOf(hidden)).origin, "client")
  })

  test("a session that is not tracked is hidden, for another reason than the right", async () => {
    const untracked = row({ state: "disabled", query: "", query_start: null })
    const { sessions, missing } = await listOf(untracked)
    assert.equal(sessions[0]?.state, "hidden")
    assert.equal(
      missing,
      "What some sessions do is hidden, because track_activities is off for them.",
    )
    const both = await listOf(untracked, row({ backend_start: null, query: "<no>" }), untracked)
    assert.match(both.missing ?? "", /pg_read_all_stats/)
    assert.ok(both.sessions.every(({ statement }) => statement === null))
  })

  test("a clock that was set back gives no negative time", async () => {
    assert.equal((await sessionOf({ in_state: "-3.2" })).stateSeconds, 0)
  })
})

describe("stopping", () => {
  test("the statement compares what tells the session and its statement", async () => {
    const session = await sessionOf({})
    assert.equal(
      postgresqlSessions.stopSql(session, "cancel"),
      `SELECT pg_cancel_backend(pid) FROM pg_stat_activity
WHERE pid = 8165 AND backend_start = '${started}'
  AND query_start = '${asked}' AND state = 'active'`,
    )
    assert.equal(
      postgresqlSessions.stopSql(session, "end"),
      `SELECT pg_terminate_backend(pid) FROM pg_stat_activity
WHERE pid = 8165 AND backend_start = '${started}'`,
    )
  })

  test("the answer is that of the server", async () => {
    const session = await sessionOf({})
    for (const [rows, expected] of [
      [[["t"]], true],
      [[["f"]], false],
      [[], false],
    ] as [Value[][], boolean][]) {
      const connection = connect()
      const sql = postgresqlSessions.stopSql(session, "end")
      connection.database.respond(sql, { rows })
      assert.equal(await postgresqlSessions.stop(connection, session, "end"), expected)
      assert.deepEqual(connection.statements, [sql])
    }
  })

  test("nothing is sent for what is refused", async () => {
    const running = await sessionOf({})
    const idle = await sessionOf({ state: "idle" })
    const hidden = await sessionOf({ backend_start: null })
    const server = await sessionOf({ backend_type: "walsender" })
    const { stop } = postgresqlSessions
    const readOnly = connect(true)
    await assert.rejects(stop(readOnly, running, "cancel"), RefusedError)
    await assert.rejects(stop(readOnly, running, "end"), RefusedError)
    const connection = connect()
    await assert.rejects(stop(connection, idle, "cancel"), RefusedError)
    await assert.rejects(stop(connection, hidden, "end"), RefusedError)
    await assert.rejects(stop(connection, server, "end"), RefusedError)
    assert.deepEqual([...readOnly.statements, ...connection.statements], [])
  })

  test("the effect says what is lost and what stays", async () => {
    const { effect } = postgresqlSessions
    const open = await sessionOf({ state: "idle in transaction" })
    assert.match(effect(open, "end"), /transaction is rolled back.*committed before stays/)
    const idle = await sessionOf({ state: "idle", in_transaction: null })
    assert.match(effect(idle, "end"), /no open transaction/)
    assert.match(effect(await sessionOf({}), "cancel"), /^The statement is undone\./)
    const vacuum = await sessionOf({ backend_type: "autovacuum worker" })
    assert.match(effect(vacuum, "cancel"), /starts it again/)
  })
})
