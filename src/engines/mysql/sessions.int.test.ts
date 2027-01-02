// The sessions of two versions of MySQL and two of MariaDB. They need accounts, and the log of what the
// server received, which a shared server cannot give. Each test stops only what it opened itself.
// `mysql:8.4` runs here without `performance_schema`, and `mysql:9` with it.
import assert from "node:assert/strict"
import { test } from "node:test"
import { engineFor } from "../../../test/engines/mysql/subject.ts"
import { errorOf, readValue, same } from "../../../test/helpers/connection.ts"
import {
  type LoginServer,
  onEach,
  rootPassword,
  useLoginServers,
} from "../../../test/helpers/login-servers.ts"
import {
  type Connection,
  RefusedError,
  ServerError,
  type ServerSession,
  type SessionList,
  type SessionRules,
  type SessionStop,
} from "../../core/index.ts"
import { openConnection } from "./client/connection.ts"
import { type Detail, sessionsSql } from "./sessions.ts"

const password = "a password"

const servers = useLoginServers((server) => {
  server.run(`
    CREATE DATABASE shop;
    CREATE TABLE shop.notes (id INT PRIMARY KEY, label VARCHAR(40));
    INSERT INTO shop.notes VALUES (1, 'a'), (2, 'b');
    CREATE USER app IDENTIFIED BY '${password}';
    GRANT SELECT, UPDATE ON shop.* TO app;
    CREATE USER watcher IDENTIFIED BY '${password}';
    GRANT PROCESS ON *.* TO watcher;
    GRANT SELECT ON shop.* TO watcher;
    SET GLOBAL log_output = 'TABLE';
    SET GLOBAL general_log = ON;
  `)
})

/** Longer than any test: what runs it is always stopped. */
const slow = "SELECT SLEEP(600)"

/** A server with the connections that a test opens to it. */
class Programs {
  readonly server: LoginServer
  readonly rules: SessionRules
  readonly #opened: Connection[] = []

  constructor(server: LoginServer) {
    const { sessions } = engineFor(server.version.isMariaDb).admin
    assert.ok(sessions !== null)
    this.server = server
    this.rules = sessions
  }

  async open(user = "root", readOnly = false): Promise<Connection> {
    const { isMariaDb } = this.server.version
    const connection = await openConnection(
      {
        host: "localhost",
        port: this.server.port,
        database: "shop",
        user,
        sslMode: "require",
        sslRootCert: null,
        readOnly,
      },
      user === "root" ? rootPassword : password,
      {
        dialect: engineFor(isMariaDb).dialect,
        isMariaDb,
        allowCleartextPassword: true,
        timeoutMs: 120_000,
        applicationName: `program of ${user}`,
      },
    )
    this.#opened.push(connection)
    return connection
  }

  async close(): Promise<void> {
    for (const connection of this.#opened) {
      await connection.close()
    }
  }

  list(admin: Connection): Promise<SessionList> {
    return this.rules.list(admin, { timeoutMs: 60_000 })
  }

  /** The session of a connection, as another one sees it. */
  async sessionOf(admin: Connection, { sessionId }: Connection): Promise<ServerSession> {
    const { sessions } = await this.list(admin)
    const session = sessions.find(({ id }) => id === sessionId)
    assert.ok(session !== undefined, `session ${sessionId} is not in the list`)
    return session
  }

  /**
   * Reads the list again until a session is as a test needs it: a statement takes a moment to start,
   * and the servers tell the same of the transactions until nobody asked for a tenth of a second.
   */
  async sessionWhen(
    admin: Connection,
    connection: Connection,
    isReady: (session: ServerSession) => boolean,
  ): Promise<ServerSession> {
    const end = Date.now() + 60_000
    for (;;) {
      const session = await this.sessionOf(admin, connection)
      if (isReady(session)) {
        return session
      }
      assert.ok(Date.now() < end, `it is ${session.state}: ${session.statement}`)
      await pause(150)
    }
  }

  sessionIn(admin: Connection, connection: Connection, state: string): Promise<ServerSession> {
    return this.sessionWhen(admin, connection, (session) => session.state === state)
  }

  /** What the server received to stop a session so far. */
  kills(): string[] {
    return this.server
      .run("SELECT argument FROM mysql.general_log WHERE argument LIKE 'KILL%' ORDER BY event_time")
      .split("\n")
      .slice(1)
  }
}

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}

/** Runs a test on each server, and closes what it opened. */
function onEachServer(check: (programs: Programs) => Promise<void>): Promise<void> {
  return onEach(servers, async (server) => {
    const programs = new Programs(server)
    try {
      await check(programs)
    } finally {
      await programs.close()
    }
  })
}

/** Waits for a statement that is stopped: MySQL ends `SLEEP` without an error. */
async function over(statement: Promise<unknown>): Promise<void> {
  try {
    await statement
  } catch {
    // It was stopped, or its connection closed after a test that failed.
  }
}

/** The same session with another statement, as if it had been read before that one started. */
function readEarlier(session: ServerSession, statementId: string | null): ServerSession {
  return {
    id: session.id,
    startedAt: session.startedAt,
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

async function refusal(stopping: Promise<unknown>): Promise<string> {
  const error = await errorOf(stopping)
  assert.ok(error instanceof RefusedError, String(error))
  return error.message
}

const write = "UPDATE notes SET label = 'c' WHERE id = 1"

/** Starts a write that waits for a row. When the test fails before it ends, only that is told. */
function startWrite(connection: Connection): Promise<unknown> {
  const writing = connection.query(write)
  void over(writing)
  return writing
}

test("each session has its state, and one that waits for a row has what blocks it", () =>
  onEachServer(async (programs) => {
    const { isMariaDb } = programs.server.version
    const admin = await programs.open()
    // The server tells the start of a transaction in its own time zone.
    await admin.query("SET time_zone = '+09:00'")
    const holder = await programs.open("app")
    const waiter = await programs.open("app")
    const idle = await programs.open("app")
    await holder.query("BEGIN")
    await holder.query(write)
    await idle.query("SELECT 'last'")
    const waiting = startWrite(waiter)

    const hasDetails = (await readValue(admin, "SELECT @@performance_schema")) === "1"
    const first = await programs.sessionIn(admin, waiter, "waiting")
    same(first.blockedBy, isMariaDb || hasDetails ? [holder.sessionId ?? 0] : [])
    assert.equal(first.statement, write)
    assert.ok((first.stateSeconds ?? 999) < 600)
    assert.ok((first.transactionSeconds ?? 999) < 600)

    const open = await programs.sessionOf(admin, holder)
    same(
      [open.state, open.origin, open.user, open.database, open.application, open.statement],
      ["in-transaction", "client", "app", "shop", hasDetails ? "program of app" : null, null],
    )
    assert.equal(open.startedAt, null)
    assert.equal(open.blockedBy.length, 0)
    assert.ok((open.transactionSeconds ?? 999) < 600)
    assert.match(open.client ?? "", /^[\d.a-f:]*[\da-f]$/)

    const calm = await programs.sessionOf(admin, idle)
    assert.equal(calm.state, "idle")
    assert.equal(calm.transactionSeconds, null)

    const { sessions, missing } = await programs.list(admin)
    assert.equal(missing, null)
    same(
      sessions.filter(({ user }) => user === "app").map(({ state }) => state),
      ["waiting", "in-transaction", "idle"],
    )
    assert.ok(!sessions.some(({ id }) => id === admin.sessionId))
    if (!isMariaDb) {
      const scheduler = sessions.find(({ user }) => user === "event_scheduler")
      // What it does changes just after the server was put back as new.
      assert.equal(scheduler?.origin, "server")
      assert.ok((scheduler?.application ?? "") !== "")
    }
    await holder.query("ROLLBACK")
    await waiting
  }))

test("the threads of the server, the addresses and the other locks are told apart", () =>
  onEachServer(async (programs) => {
    const admin = await programs.open()
    // A table in place of the process list, for what nobody can bring about here.
    await admin.query(`CREATE TABLE processes (id BIGINT, user VARCHAR(40), host VARCHAR(80),
      db VARCHAR(40), command VARCHAR(40), time INT, state VARCHAR(80), info TEXT, query_id INT)`)
    await admin.query(`INSERT INTO processes (id, user, host, command, state, info) VALUES
      (900001, 'system user', '', 'Connect', 'Waiting for source to send event', NULL),
      (900002, 'replica', '10.0.4.9:4000', 'Binlog Dump GTID', '', NULL),
      (900003, 'event_scheduler', 'localhost', NULL, '', NULL),
      (900004, 'ada', 'localhost', 'Sleep', '', NULL),
      (900005, 'ada', 'fe80::1:4000', 'Query', 'Waiting for global read lock', 'FLUSH'),
      (900006, 'ada', 'db.example:4000', 'Query', 'Waiting for handler commit', 'COMMIT')`)
    const expected = [
      "server|Waiting for source to send event||idle",
      "server|Binlog Dump GTID|10.0.4.9|idle",
      "server|event_scheduler||idle",
      "client|||idle",
      "client||fe80::1|waiting",
      "client||db.example|running",
    ]
    const { isMariaDb } = programs.server.version
    for (const detail of ["transactions", "processes"] as Detail[]) {
      const sql = sessionsSql("processes", detail, isMariaDb, null)
      const [result] = await admin.query(`${sql} ORDER BY p.id`)
      const lines = (result?.rows ?? []).map((row) =>
        [row.at(2), row.at(5), row.at(6), row.at(7)].map((value) => value ?? "").join("|"),
      )
      same(lines, expected)
    }
    await admin.query("DROP TABLE processes")
  }))

test("those that only read and lock a row are named when the server tells them apart", () =>
  onEachServer(async (programs) => {
    const admin = await programs.open()
    const reader = await programs.open()
    const other = await programs.open()
    const waiter = await programs.open()
    for (const connection of [reader, other]) {
      await connection.query("BEGIN")
      await connection.query("SELECT * FROM notes WHERE id = 1 LOCK IN SHARE MODE")
    }
    const waiting = startWrite(waiter)
    const first = await programs.sessionIn(admin, waiter, "waiting")
    const hasDetails = (await readValue(admin, "SELECT @@performance_schema")) === "1"
    // MariaDB gives both the number 0.
    same(
      first.blockedBy.toSorted((a, b) => a - b),
      hasDetails ? [reader.sessionId ?? 0, other.sessionId ?? 0] : [],
    )
    await other.query("ROLLBACK")
    const { isMariaDb } = programs.server.version
    if (isMariaDb || hasDetails) {
      const last = await programs.sessionWhen(
        admin,
        waiter,
        ({ blockedBy }) => blockedBy.length === 1,
      )
      same(last.blockedBy, [reader.sessionId ?? 0])
    }
    await reader.query("ROLLBACK")
    await waiting
  }))

test("a session that waits for a whole table waits too", () =>
  onEachServer(async (programs) => {
    const admin = await programs.open()
    const holder = await programs.open()
    const waiter = await programs.open()
    await holder.query("BEGIN")
    await holder.query("SELECT * FROM notes")
    const waiting = over(waiter.query("ALTER TABLE notes COMMENT 'changed'"))
    const session = await programs.sessionIn(admin, waiter, "waiting")
    same(session.blockedBy, [])
    assert.equal(await programs.rules.stop(admin, session, "cancel"), true)
    await waiting
    await programs.sessionIn(admin, holder, "in-transaction")
  }))

test("cancelling stops the statement that was listed, and no other one", () =>
  onEachServer(async (programs) => {
    const { stop } = programs.rules
    const admin = await programs.open()
    const worker = await programs.open()
    const before = programs.kills().length
    const running = over(worker.query(slow))
    const session = await programs.sessionIn(admin, worker, "running")
    const earlier = readEarlier(session, String(Number(session.statementId) - 5))
    assert.equal(await stop(admin, earlier, "cancel"), false)
    assert.equal(programs.kills().length, before)

    assert.equal(await stop(admin, session, "cancel"), true)
    await running
    await programs.sessionIn(admin, worker, "idle")
    assert.equal(await stop(admin, session, "cancel"), false)
    assert.equal(programs.kills().length, before + 1)

    // The same session and the same text, but another statement. MySQL only tells the second when it
    // started, so this one starts some seconds later.
    await pause(3000)
    const next = over(worker.query(slow))
    const followed = await programs.sessionIn(admin, worker, "running")
    assert.equal(followed.statement, session.statement)
    assert.equal(await stop(admin, session, "cancel"), false)
    assert.equal((await programs.sessionOf(admin, worker)).state, "running")
    assert.equal(programs.kills().length, before + 1)
    assert.equal(await stop(admin, followed, "cancel"), true)
    await next

    // Another text, at once.
    const last = over(worker.query("SELECT SLEEP(601)"))
    await programs.sessionIn(admin, worker, "running")
    assert.equal(await stop(admin, followed, "cancel"), false)
    assert.equal(programs.kills().length, before + 2)
    await worker.cancel()
    await last
  }))

test("cancelling leaves the transaction open, and ending undoes it", () =>
  onEachServer(async (programs) => {
    const { stop } = programs.rules
    const admin = await programs.open()
    const worker = await programs.open()
    const bystander = await programs.open()
    await worker.query("BEGIN")
    await worker.query("UPDATE notes SET label = 'lost' WHERE id = 2")
    const running = over(worker.query(slow))
    assert.equal(
      await stop(admin, await programs.sessionIn(admin, worker, "running"), "cancel"),
      true,
    )
    await running
    const session = await programs.sessionIn(admin, worker, "in-transaction")
    assert.equal(await readValue(worker, "SELECT label FROM notes WHERE id = 2"), "lost")

    assert.equal(await stop(admin, session, "end"), true)
    await errorOf(worker.query("SELECT 1"))
    await bystander.query("UPDATE notes SET label = concat(label, '!') WHERE id = 2")
    assert.match((await readValue(admin, "SELECT label FROM notes WHERE id = 2")) ?? "", /^b!+$/)
    assert.equal(await stop(admin, session, "end"), false)
  }))

test("the server receives exactly what the question shows", () =>
  onEachServer(async (programs) => {
    const { stop, stopSql } = programs.rules
    const { isMariaDb } = programs.server.version
    const admin = await programs.open()
    const worker = await programs.open()
    const before = programs.kills().length
    const running = over(worker.query(slow))
    const session = await programs.sessionIn(admin, worker, "running")
    assert.equal(await stop(admin, session, "cancel"), true)
    await running
    assert.equal(await stop(admin, session, "end"), true)
    const { id, statementId } = session
    const expected = [
      isMariaDb ? `KILL QUERY ID ${statementId}` : `KILL QUERY ${id}`,
      `KILL CONNECTION ${id}`,
    ]
    same([stopSql(session, "cancel"), stopSql(session, "end")], expected)
    same(programs.kills().slice(before), expected)
  }))

test("an account without PROCESS gets its own sessions, which it can stop, and the sentence", () =>
  onEachServer(async (programs) => {
    const admin = await programs.open()
    const app = await programs.open("app")
    const worker = await programs.open("app")
    const running = over(worker.query(slow))
    const session = await programs.sessionIn(app, worker, "running")
    const { sessions, missing } = await programs.list(app)
    same(
      sessions.map(({ id }) => id),
      [worker.sessionId ?? 0],
    )
    assert.ok((await programs.list(admin)).sessions.length > 1)
    assert.equal(
      missing,
      "Only the sessions of this account are shown, without their transactions. PROCESS shows all.",
    )
    same([session.transactionSeconds, session.application], [null, null])
    assert.equal(await programs.rules.stop(app, session, "cancel"), true)
    await running
  }))

test("the server says itself that an account may not stop a session, or see the locks", () =>
  onEachServer(async (programs) => {
    const { isMariaDb } = programs.server.version
    const watcher = await programs.open("watcher")
    const holder = await programs.open()
    const waiter = await programs.open()
    assert.equal((await programs.list(watcher)).missing, null)
    await holder.query("BEGIN")
    await holder.query(write)
    const waiting = startWrite(waiter)
    const session = await programs.sessionIn(watcher, waiter, "waiting")
    const { missing } = await programs.list(watcher)
    assert.equal(
      missing,
      isMariaDb
        ? null
        : "Who holds a lock is hidden. SELECT on performance_schema.data_lock_waits shows it.",
    )
    same(session.blockedBy, isMariaDb ? [holder.sessionId ?? 0] : [])
    for (const how of ["cancel", "end"] as SessionStop[]) {
      const error = await errorOf(programs.rules.stop(watcher, session, how))
      assert.ok(error instanceof ServerError, String(error))
      assert.equal(error.problem, "permission")
    }
    await holder.query("ROLLBACK")
    await waiting
  }))

test("a read-only connection lists the sessions, and sends nothing to stop one", () =>
  onEachServer(async (programs) => {
    const reader = await programs.open("root", true)
    const worker = await programs.open()
    const before = programs.kills().length
    const running = over(worker.query(slow))
    const session = await programs.sessionIn(reader, worker, "running")
    for (const how of ["cancel", "end"] as SessionStop[]) {
      assert.equal(
        await refusal(programs.rules.stop(reader, session, how)),
        "This profile is read-only. Nothing was stopped.",
      )
    }
    assert.equal(programs.kills().length, before)
    await worker.cancel()
    await running
  }))
