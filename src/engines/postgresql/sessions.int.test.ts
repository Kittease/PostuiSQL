// The sessions of a real server: each test lists and stops those that it opened itself.
// `test/connection-native.int.test.ts` compiles this file and runs it again as a native executable.
import assert from "node:assert/strict"
import { test } from "node:test"
import { connectionsTo, errorOf, readValue, same } from "../../../test/helpers/connection.ts"
import { createTestDatabase } from "../../../test/helpers/db.ts"
import {
  type Connection,
  isCancelled,
  PgError,
  RefusedError,
  type ServerSession,
  type SessionList,
  type SessionStop,
} from "../../core/index.ts"
import { postgresqlSessions } from "./sessions.ts"

const db = createTestDatabase()
db.psql("CREATE TABLE notes (id int PRIMARY KEY, label text); INSERT INTO notes VALUES (1, 'a')")
const { targetWith, withConnection } = connectionsTo(db)

/** Longer than any test: what runs it is always stopped. */
const slow = "SELECT pg_sleep(600)"

/** Opens as many sessions as `use` takes, which the server calls `program 1`, `program 2`... */
async function withPrograms(
  count: number,
  use: (programs: readonly Connection[]) => Promise<void>,
  opened: readonly Connection[] = [],
): Promise<void> {
  if (opened.length === count) {
    return use(opened)
  }
  await withConnection(
    targetWith(),
    (connection) => withPrograms(count, use, [...opened, connection]),
    { applicationName: `program ${opened.length + 1}` },
  )
}

/** The program of a place in the list, from 1. */
function program(programs: readonly Connection[], place: number): Connection {
  const found = programs.at(place - 1)
  assert.ok(found !== undefined)
  return found
}

function list(admin: Connection): Promise<SessionList> {
  return postgresqlSessions.list(admin, { timeoutMs: 60_000 })
}

/** The session of a connection, as another one sees it. */
async function sessionOf(admin: Connection, { sessionId }: Connection): Promise<ServerSession> {
  const { sessions } = await list(admin)
  const session = sessions.find(({ id }) => id === sessionId)
  assert.ok(session !== undefined, `session ${sessionId} is not in the list`)
  return session
}

/** Reads the list again until a session is in a state: a statement takes a moment to start. */
async function sessionIn(
  admin: Connection,
  connection: Connection,
  state: string,
  statement: string | null = null,
): Promise<ServerSession> {
  const end = Date.now() + 60_000
  for (;;) {
    const session = await sessionOf(admin, connection)
    if (session.state === state && (statement === null || session.statement === statement)) {
      return session
    }
    assert.ok(Date.now() < end, `it is ${session.state}, not ${state}: ${session.statement}`)
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 20)
    })
  }
}

/** The same session with other times, as if it had been read before another one took its place. */
function readEarlier(
  session: ServerSession,
  startedAt: string | null,
  statementId: string | null,
): ServerSession {
  return {
    id: session.id,
    startedAt,
    origin: session.origin,
    user: session.user,
    database: session.database,
    application: session.application,
    client: session.client,
    state: session.state,
    stateSeconds: session.stateSeconds,
    transactionSeconds: session.transactionSeconds,
    blockedBy: session.blockedBy,
    statement: session.statement,
    statementId,
  }
}

const longAgo = "2020-01-01 00:00:00.000000+00"

async function refusal(stopping: Promise<unknown>): Promise<string> {
  const error = await errorOf(stopping)
  assert.ok(error instanceof RefusedError, String(error))
  return error.message
}

test("each session has its state, and one that waits has what blocks it", async () => {
  await withPrograms(6, async (programs) => {
    const admin = program(programs, 1)
    const holder = program(programs, 2)
    const waiter = program(programs, 3)
    const failed = program(programs, 4)
    const idle = program(programs, 5)
    const second = program(programs, 6)
    const write = "UPDATE notes SET label = 'b' WHERE id = 1"
    await holder.query("BEGIN")
    await holder.query(write)
    await failed.query("BEGIN")
    await errorOf(failed.query("SELECT 1 / 0"))
    await idle.query("SELECT 'last'")
    const waiting = waiter.query(write)
    const first = await sessionIn(admin, waiter, "waiting")
    const waitingToo = second.query(write)

    same(first.blockedBy, [holder.sessionId ?? 0])
    assert.equal(first.statement, write)
    assert.ok(first.transactionSeconds !== null && first.stateSeconds !== null)
    const last = await sessionIn(admin, second, "waiting")
    assert.ok(last.blockedBy.length > 0)

    const open = await sessionOf(admin, holder)
    same(
      [open.state, open.origin, open.user, open.database, open.application, open.statement],
      ["in-transaction", "client", "postuisql", db.name, "program 2", write],
    )
    same(open.blockedBy, [])
    assert.ok(open.transactionSeconds !== null)
    assert.match(open.startedAt ?? "", /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{6}\+00$/)
    assert.match(open.client ?? "", /^[\d.:a-f]+$/)

    assert.equal((await sessionOf(admin, failed)).state, "failed-transaction")
    const calm = await sessionOf(admin, idle)
    same([calm.state, calm.statement], ["idle", "SELECT 'last'"])
    assert.equal(calm.transactionSeconds, null)

    const { sessions, missing } = await list(admin)
    assert.equal(missing, null)
    // The server also has the sessions of the other tests, and an autovacuum can come here.
    const own = sessions.filter(
      ({ database, origin }) => database === db.name && origin === "client",
    )
    same(
      own.map(({ state }) => state),
      ["waiting", "waiting", "in-transaction", "failed-transaction", "idle"],
    )
    assert.ok(!sessions.some(({ id }) => id === admin.sessionId))
    assert.ok(sessions.some(({ origin, application }) => origin === "server" && application))

    await holder.query("ROLLBACK")
    await Promise.all([waiting, waitingToo])
  })
})

test("the times find the session whatever the settings of the one that asks", async () => {
  await withPrograms(2, async (programs) => {
    const admin = program(programs, 1)
    await admin.query("SET DateStyle TO 'SQL, DMY'; SET TimeZone TO 'Asia/Tokyo'")
    const other = program(programs, 2)
    const before = await sessionOf(admin, other)
    assert.match(before.startedAt ?? "", /^\d{4}-.*\+00$/)
    assert.equal(await postgresqlSessions.stop(admin, before, "end"), true)
  })
})

test("cancelling stops the statement that was listed, and no other one", async () => {
  await withPrograms(2, async (programs) => {
    const admin = program(programs, 1)
    const worker = program(programs, 2)
    const running = errorOf(worker.query(slow))
    const session = await sessionIn(admin, worker, "running", slow)
    const { stop } = postgresqlSessions
    const other = readEarlier(session, longAgo, session.statementId)
    assert.equal(await stop(admin, other, "cancel"), false)
    const earlier = readEarlier(session, session.startedAt, longAgo)
    assert.equal(await stop(admin, earlier, "cancel"), false)
    assert.equal((await sessionOf(admin, worker)).statementId, session.statementId)

    assert.equal(await stop(admin, session, "cancel"), true)
    assert.ok(isCancelled(await running))
    await sessionIn(admin, worker, "idle")
    assert.equal(await stop(admin, session, "cancel"), false)

    // The same session, with the same text, but another statement than the one of the list.
    const next = errorOf(worker.query(slow))
    const followed = await sessionIn(admin, worker, "running", slow)
    assert.notEqual(followed.statementId, session.statementId)
    assert.equal(await stop(admin, session, "cancel"), false)
    assert.equal((await sessionOf(admin, worker)).statementId, followed.statementId)
    assert.equal(await stop(admin, followed, "cancel"), true)
    assert.ok(isCancelled(await next))
  })
})

test("ending closes the session that was listed, and undoes its transaction", async () => {
  await withPrograms(3, async (programs) => {
    const admin = program(programs, 1)
    const worker = program(programs, 2)
    const bystander = program(programs, 3)
    await worker.query("BEGIN")
    await worker.query("INSERT INTO notes VALUES (2, 'lost')")
    const session = await sessionIn(admin, worker, "in-transaction")
    const { stop } = postgresqlSessions
    assert.equal(await stop(admin, readEarlier(session, longAgo, null), "end"), false)
    assert.equal(await readValue(worker, "SELECT count(*) FROM notes"), "2")

    const listed = await sessionOf(admin, worker)
    assert.equal(await stop(admin, listed, "end"), true)
    await errorOf(worker.query("SELECT 1"))
    assert.equal(await readValue(admin, "SELECT count(*) FROM notes"), "1")
    assert.equal(await readValue(bystander, "SELECT 'alive'"), "alive")
    assert.equal(await stop(admin, listed, "end"), false)
  })
})

test("the server receives exactly what the question shows", async () => {
  await withPrograms(3, async (programs) => {
    const admin = program(programs, 1)
    const worker = program(programs, 2)
    const observer = program(programs, 3)
    const running = errorOf(worker.query(slow))
    for (const how of ["cancel", "end"] as SessionStop[]) {
      const session =
        how === "cancel"
          ? await sessionIn(admin, worker, "running", slow)
          : await sessionIn(admin, worker, "idle")
      assert.equal(await postgresqlSessions.stop(admin, session, how), true)
      const received = await sessionOf(observer, admin)
      assert.equal(received.statement, postgresqlSessions.stopSql(session, how))
      if (how === "cancel") {
        assert.ok(isCancelled(await running))
      }
    }
  })
})

test("a role without the right gets hidden sessions, which it cannot stop", async () => {
  await withPrograms(1, async (programs) => {
    const other = program(programs, 1)
    await other.query("SELECT 'secret'")
    await withConnection(targetWith({ user: "readonly" }), async (reader) => {
      const { missing } = await list(reader)
      assert.equal(
        missing,
        "What the sessions of other roles do is hidden. The role pg_read_all_stats shows it.",
      )
      const session = await sessionOf(reader, other)
      same(
        [session.state, session.origin, session.user, session.database, session.application],
        ["hidden", "client", "postuisql", db.name, "program 1"],
      )
      same(
        [session.statement, session.startedAt, session.client, session.statementId],
        [null, null, null, null],
      )
      for (const how of ["cancel", "end"] as SessionStop[]) {
        assert.equal(
          await refusal(postgresqlSessions.stop(reader, session, how)),
          `What session ${session.id} does is hidden, so it can be neither cancelled nor ended.`,
        )
      }
      // Nothing was sent: the last statement is still the one of the list.
      const last = (await sessionOf(other, reader)).statement ?? ""
      assert.match(last, /FROM pg_catalog\.pg_stat_activity AS a/)
    })
    assert.equal(await readValue(other, "SELECT 'alive'"), "alive")
  })
})

test("the server says itself that a role may not stop a session", async () => {
  const role = db.createRole()
  db.psql(`ALTER ROLE ${role} LOGIN PASSWORD '${role}'; GRANT pg_read_all_stats TO ${role}`)
  await withPrograms(1, async (programs) => {
    const other = program(programs, 1)
    await withConnection(targetWith({ user: role }), async (reader) => {
      assert.equal((await list(reader)).missing, null)
      const session = await sessionOf(reader, other)
      assert.equal(session.state, "idle")
      const error = await errorOf(postgresqlSessions.stop(reader, session, "end"))
      assert.ok(error instanceof PgError, String(error))
      assert.equal(error.problem, "permission")
    })
  })
})

test("a read-only connection lists the sessions, and sends nothing to stop one", async () => {
  await withPrograms(2, async (programs) => {
    const other = program(programs, 1)
    const observer = program(programs, 2)
    await withConnection(targetWith({ readOnly: true }), async (reader) => {
      const session = await sessionOf(reader, other)
      const before = await sessionOf(observer, reader)
      for (const how of ["cancel", "end"] as SessionStop[]) {
        assert.equal(
          await refusal(postgresqlSessions.stop(reader, session, how)),
          "This profile is read-only. Nothing was stopped.",
        )
      }
      const after = await sessionOf(observer, reader)
      same([after.statementId, after.statement], [before.statementId, before.statement])
    })
  })
})
