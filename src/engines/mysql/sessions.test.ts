// What the tests cannot bring about on their servers: older versions, and a session that ends at the
// last moment. The rest is in `sessions.int.test.ts`.
import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { createShopDatabase, FakeConnection } from "../../core/fakes/index.ts"
import {
  RefusedError,
  type ResultSet,
  type ServerInfo,
  type ServerSession,
  type Value,
} from "../../core/index.ts"
import { MysqlError } from "./errors.ts"
import { createSessions } from "./sessions.ts"

const mysql = createSessions(false)
const mariadb = createSessions(true)

/** A row of `sessionsSql`, for a program that waits for a lock, with some values replaced. */
function row(changes: Readonly<Record<string, Value>> = {}): Value[] {
  const values: Record<string, Value> = {
    id: "8165",
    own: "0",
    origin: "client",
    user: "app_rw",
    database: "shop",
    application: "checkout-api",
    client: "10.0.4.17",
    state: "waiting",
    seconds: "12",
    open: "13",
    lockers: "8151,8151,8170",
    statement: "UPDATE orders SET status = 'paid'",
    statementId: "1000",
    ...changes,
  }
  return Object.values(values)
}

/** The row of the session that asks. */
const own = row({ id: "7", own: "1" })

interface FakeOptions {
  readonly versionNumber?: number
  /** The tables that the account may not read. */
  readonly denied?: readonly string[]
  /** The tables that are empty. */
  readonly empty?: string
  /** The number of the error that answers `KILL`. */
  readonly killError?: number
  readonly readOnly?: boolean
}

/** A server that answers every list with the same rows. */
class FakeServer extends FakeConnection {
  override readonly server: ServerInfo
  readonly #rows: Value[][]
  readonly #options: FakeOptions

  constructor(rows: Value[][], options: FakeOptions = {}) {
    super(createShopDatabase(), {
      host: "localhost",
      port: 3306,
      database: "shop",
      user: "root",
      sslMode: "prefer",
      sslRootCert: null,
      readOnly: options.readOnly ?? false,
    })
    const { versionNumber = 80_400 } = options
    this.server = { version: String(versionNumber), versionNumber, encrypted: false }
    this.#rows = rows
    this.#options = options
  }

  override async query(sql: string): Promise<readonly ResultSet[]> {
    this.statements.push(sql)
    const { denied = [], empty = "nothing", killError } = this.#options
    if (sql.startsWith("KILL") && killError !== undefined) {
      throw new MysqlError(killError, "HY000", "No.")
    }
    if (denied.some((table) => sql.includes(table))) {
      throw new MysqlError(1142, "42000", "SELECT command denied")
    }
    const rows = sql.startsWith("KILL") || sql.includes(empty) ? [] : this.#rows
    return [{ fields: [], rows, command: "", rowCount: null, notices: [] }]
  }

  get kills(): string[] {
    return this.statements.filter((sql) => sql.startsWith("KILL"))
  }

  /** The tables of each statement, in order. */
  get tables(): string[] {
    return this.statements.map((sql) =>
      [...new Set(sql.match(/(?:information|performance)_schema\.\w+/g) ?? [])].join(" "),
    )
  }
}

const programs = "performance_schema.session_connect_attrs"
const transactions = "information_schema.innodb_trx"
const processes = "performance_schema.processlist"
const oldProcesses = "information_schema.processlist"
const locks = "performance_schema.data_lock_waits"
const oldLocks = "information_schema.innodb_lock_waits"

async function sessionOf(changes: Readonly<Record<string, Value>> = {}): Promise<ServerSession> {
  const [session] = (await mysql.list(new FakeServer([own, row(changes)]), {})).sessions
  assert.ok(session !== undefined)
  return session
}

describe("the list", () => {
  test("has every field of a session, and not the one that asks", async () => {
    assert.deepEqual(await mysql.list(new FakeServer([own, row()]), {}), {
      sessions: [
        {
          id: 8165,
          startedAt: null,
          origin: "client",
          user: "app_rw",
          database: "shop",
          application: "checkout-api",
          client: "10.0.4.17",
          state: "waiting",
          stateSeconds: 12,
          transactionSeconds: 13,
          blockedBy: [8151, 8170],
          statement: "UPDATE orders SET status = 'paid'",
          statementId: "1000",
        },
      ],
      missing: null,
    })
  })

  test("comes from the tables that the version has", async () => {
    for (const [rules, versionNumber, tables] of [
      [mysql, 50_744, [programs, oldLocks, transactions, oldProcesses]],
      [mysql, 80_021, [programs, locks, transactions, oldProcesses]],
      [mysql, 80_022, [programs, locks, transactions, processes]],
      [mariadb, 110_810, [programs, oldLocks, transactions, oldProcesses]],
    ] as const) {
      const server = new FakeServer([own, row()], { versionNumber })
      await rules.list(server, {})
      assert.deepEqual(server.tables, [tables.join(" ")])
    }
  })

  test("comes from the other process list when performance_schema is off", async () => {
    const server = new FakeServer([own], { empty: processes })
    assert.deepEqual(await mysql.list(server, {}), { sessions: [], missing: null })
    assert.equal(server.statements.length, 2)
    assert.ok(server.tables[1]?.endsWith(oldProcesses))
  })

  test("asks for less when the account has no right, and says what is missing", async () => {
    const withoutLocks =
      "Who holds a lock is hidden. SELECT on performance_schema.data_lock_waits shows it."
    for (const [rules, lockers, missing] of [
      [mysql, "0", withoutLocks],
      [mysql, null, null],
      // The locks were read: a transaction that was prepared has the session 0.
      [mariadb, "0", null],
    ] as const) {
      const server = new FakeServer([own, row({ lockers })], { denied: [programs] })
      const list = await rules.list(server, {})
      assert.equal(list.missing, missing)
      assert.deepEqual(list.sessions[0]?.blockedBy, [])
    }
    const app = new FakeServer([own], { denied: [programs, transactions] })
    assert.match((await mysql.list(app, {})).missing ?? "", /PROCESS shows all\.$/)
    assert.equal(app.tables.at(-1), processes)
  })

  test("another error is told", async () => {
    await assert.rejects(mysql.list(new FakeServer([], { denied: [""] }), {}), {
      problem: "permission",
    })
  })
})

describe("stopping", () => {
  test("MySQL compares the text, and the second within the turn of a clock", async () => {
    const session = await sessionOf()
    for (const [changes, expected] of [
      [{}, true],
      [{ statementId: "1001" }, true],
      [{ statementId: "1002" }, false],
      [{ statementId: "998" }, false],
      [{ statement: "UPDATE orders SET status = 'void'" }, false],
      [{ statement: null }, false],
      [{ id: "8166" }, false],
    ] as [Record<string, Value>, boolean][]) {
      const server = new FakeServer([own, row(changes)])
      assert.equal(await mysql.stop(server, session, "cancel"), expected)
      assert.deepEqual(server.kills, expected ? ["KILL QUERY 8165"] : [])
      // Nothing else is read in between.
      assert.equal(server.tables[0], processes)
    }
  })

  test("MariaDB compares the number of the statement", async () => {
    const session = await sessionOf()
    for (const [statementId, kills] of [
      ["1000", ["KILL QUERY ID 1000"]],
      ["1001", []],
    ] as [string, string[]][]) {
      const server = new FakeServer([own, row({ statementId })])
      assert.equal(await mariadb.stop(server, session, "cancel"), kills.length > 0)
      assert.deepEqual(server.kills, kills)
    }
  })

  test("ending compares the account and the address, and not the statement", async () => {
    const session = await sessionOf()
    for (const [changes, expected] of [
      [{ statement: null, statementId: "2000", state: "idle" }, true],
      [{ user: "etl" }, false],
      [{ client: "10.0.4.18" }, false],
    ] as [Record<string, Value>, boolean][]) {
      const server = new FakeServer([own, row(changes)])
      assert.equal(await mysql.stop(server, session, "end"), expected)
      assert.deepEqual(server.kills, expected ? ["KILL CONNECTION 8165"] : [])
    }
  })

  test("one that ends before the request is over already, and another error is told", async () => {
    const session = await sessionOf()
    for (const killError of [1094, 1957]) {
      const server = new FakeServer([own, row()], { killError })
      assert.equal(await mariadb.stop(server, session, "cancel"), false)
    }
    const denied = new FakeServer([own, row()], { killError: 1095 })
    await assert.rejects(mysql.stop(denied, session, "end"), { problem: "permission" })
  })

  test("nothing is sent for what is refused", async () => {
    const running = await sessionOf()
    const idle = await sessionOf({ state: "idle" })
    const replica = await sessionOf({ origin: "server" })
    const readOnly = new FakeServer([own, row()], { readOnly: true })
    await assert.rejects(mysql.stop(readOnly, running, "cancel"), RefusedError)
    await assert.rejects(mysql.stop(readOnly, running, "end"), RefusedError)
    const server = new FakeServer([own, row()])
    await assert.rejects(mysql.stop(server, idle, "cancel"), RefusedError)
    await assert.rejects(mysql.stop(server, replica, "end"), RefusedError)
    assert.deepEqual([...readOnly.statements, ...server.statements], [])
  })

  test("the effect says what is lost and what stays, and no more than what is known", async () => {
    const { effect } = mysql
    assert.match(effect(await sessionOf(), "end"), /^Its open transaction is rolled back/)
    const unknown = await sessionOf({ open: null })
    assert.match(effect(unknown, "end"), /^A transaction that is open is rolled back/)
    assert.match(effect(unknown, "cancel"), /stays open, with its locks\.$/)
  })
})
