// Reading rows in pages, on the development server. `test/connection-native.int.test.ts` compiles
// this file and runs it again as a native executable.
import assert from "node:assert/strict"
import { connect as dial } from "node:net"
import { test } from "node:test"
import {
  connectionErrorOf,
  connectionsTo,
  errorOf,
  pgErrorOf,
  readValue,
  same,
} from "../../test/helpers/connection.ts"
import { createTestDatabase } from "../../test/helpers/db.ts"
import { listen } from "../../test/helpers/servers.ts"
import { timeLimit } from "../../test/helpers/speed.ts"
import type { Connection, Portal, PortalPage, TransactionState } from "../core/connection.ts"
import { isCancelled, RefusedError } from "../core/errors.ts"
import type { Notice, Value } from "../core/result.ts"
import { BackendParser } from "./protocol/parser.ts"

const db = createTestDatabase()
const { targetWith, withConnection } = connectionsTo(db)

function connected(use: (connection: Connection) => Promise<void>): Promise<void> {
  return withConnection(targetWith(), use)
}

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}

async function assertUsable(connection: Connection): Promise<void> {
  assert.equal(await readValue(connection, "SELECT 'usable'"), "usable")
}

const end: PortalPage = { rows: [], done: true }
const numbers = "SELECT i FROM generate_series(1, 1000) i"

test("reads audit.events without ever holding more than one page of 500 rows", async () => {
  const { port: serverPort } = targetWith()
  /** The rows the server sent that `fetch` has not returned yet, now and at most. */
  let held = 0
  let mostHeld = 0
  const port = await listen((socket) => {
    const server = dial(serverPort, "127.0.0.1")
    const parser = new BackendParser()
    server.on("error", () => {})
    server.on("close", () => socket.destroy())
    socket.on("close", () => server.destroy())
    socket.on("data", (chunk: Buffer) => server.write(chunk))
    server.on("data", (chunk: Buffer) => {
      for (const message of parser.push(chunk)) {
        if (message.type === "dataRow") {
          held++
        }
      }
      mostHeld = Math.max(mostHeld, held)
      socket.write(chunk)
    })
  })
  await withConnection(targetWith({ port, sslMode: "disable" }), async (connection) => {
    // The types read when connecting are not part of it.
    held = 0
    mostHeld = 0
    const portal = await connection.openPortal("SELECT * FROM audit.events", [])
    assert.equal(mostHeld, 0)
    let pages = 0
    let rows = 0
    let done = false
    while (!done) {
      const page = await portal.fetch(500)
      held -= page.rows.length
      rows += page.rows.length
      pages++
      done = page.done
    }
    assert.equal(rows, 1_000_000)
    // The last page is empty: only then does the server see that nothing is left.
    assert.equal(pages, 2001)
    assert.equal(mostHeld, 500)
    assert.equal(held, 0)
    await assertUsable(connection)
  })
})

test("gives the fields and the pages, with parameters or without", async () => {
  await connected(async (connection) => {
    const orders = Number(await readValue(connection, "SELECT 'orders'::regclass::oid"))
    const attempts: [sql: string, params: Value[]][] = [
      ["SELECT id FROM orders WHERE id <= 5 ORDER BY id", []],
      ["SELECT id FROM orders WHERE id <= $1 ORDER BY id", ["5"]],
    ]
    for (const [sql, params] of attempts) {
      const portal = await connection.openPortal(sql, params)
      same(portal.fields, [
        { name: "id", typeOid: 20, typeModifier: -1, tableOid: orders, columnNumber: 1 },
      ])
      same(await portal.fetch(2), { rows: [["1"], ["2"]], done: false })
      same(await portal.fetch(2), { rows: [["3"], ["4"]], done: false })
      same(await portal.fetch(2), { rows: [["5"]], done: true })
      same(await portal.fetch(2), end)
      await portal.close()
      await assertUsable(connection)
    }
    const none = await connection.openPortal("SELECT id FROM orders WHERE false", [])
    assert.equal(none.fields.length, 1)
    same(await none.fetch(10), end)
    for (const limit of [0, -1, 1.5]) {
      const portal = await connection.openPortal(numbers, [])
      assert.ok((await errorOf(portal.fetch(limit))) instanceof RefusedError)
      assert.equal((await portal.fetch(3)).rows.length, 3)
      await portal.close()
    }
    // Two calls at once are answered in order.
    const portal = await connection.openPortal(numbers, [])
    const first = portal.fetch(1)
    const second = portal.fetch(1)
    same((await second).rows, [["2"]])
    same((await first).rows, [["1"]])
    await portal.close()
  })
})

test("closing a suspended portal frees it", async () => {
  await connected(async (connection) => {
    const read = async () => {
      const portal = await connection.openPortal("SELECT * FROM products", [])
      assert.equal((await portal.fetch(1)).done, false)
      return portal
    }
    for (let turn = 0; turn < 3; turn++) {
      const portal = await read()
      await portal.close()
      await portal.close()
      same(await portal.fetch(1), end)
    }
    // In a transaction block, only Close drops a portal: the name would still be taken.
    await connection.query("BEGIN")
    for (let turn = 0; turn < 3; turn++) {
      const portal = await read()
      await portal.close()
      assert.equal(await readValue(connection, "SELECT count(*) FROM pg_cursors"), "0")
      assert.equal(connection.transactionState, "in-transaction")
    }
    // Refused while a portal reads the table.
    await connection.query("ALTER TABLE products ADD COLUMN extra int")
    await connection.query("ROLLBACK")
  })
})

test("keeps the other calls waiting until it is done or closed", async () => {
  await connected(async (connection) => {
    for (const finish of [
      (portal: Portal) => portal.close(),
      async (portal: Portal) => {
        await portal.fetch(5000)
      },
    ]) {
      const portal = await connection.openPortal(numbers, [])
      let answered = false
      const other = connection.query("SELECT 1").then(() => {
        answered = true
      })
      await portal.fetch(1)
      await pause(30)
      assert.equal(answered, false)
      await finish(portal)
      await other
      assert.equal(answered, true)
    }
  })
})

test("runs a statement without rows at once", async () => {
  await connected(async (connection) => {
    await connection.query("CREATE TABLE notes (id int)")
    const attempts: [sql: string, params: Value[]][] = [
      ["INSERT INTO notes VALUES (1)", []],
      ["INSERT INTO notes VALUES ($1)", ["2"]],
      ["", []],
      // Refused in a transaction block, so there is none.
      ["VACUUM notes", []],
    ]
    for (const [sql, params] of attempts) {
      const portal = await connection.openPortal(sql, params)
      same(portal.fields, [])
      same(await portal.fetch(10), end)
      await portal.close()
    }
    assert.equal(await readValue(connection, "SELECT count(*) FROM notes"), "2")
  })
})

test("a write that returns rows is kept, even when they are not all read", async () => {
  await connected(async (connection) => {
    await connection.query("CREATE TABLE kept AS SELECT i FROM generate_series(1, 10) i")
    const portal = await connection.openPortal("UPDATE kept SET i = i + $1 RETURNING i", ["100"])
    same(await portal.fetch(1), { rows: [["101"]], done: false })
    assert.equal(db.psql("SELECT max(i) FROM kept"), "10")
    await portal.close()
    assert.equal(db.psql("SELECT min(i) FROM kept"), "101")
  })
})

test("an error at any step closes the portal and leaves the connection usable", async () => {
  await connected(async (connection) => {
    await connection.query("CREATE TABLE late (id int UNIQUE DEFERRABLE INITIALLY DEFERRED)")
    const openings: [sql: string, params: Value[], code: string][] = [
      ["selec 1", [], "42601"],
      ["selec $1", ["1"], "42601"],
      ["select 1; select 2", [], "42601"],
      ["select $1::order_status", ["nope"], "22P02"],
      ["insert into late values (1), (1)", [], "23505"],
    ]
    for (const [sql, params, code] of openings) {
      assert.equal((await pgErrorOf(connection.openPortal(sql, params))).code, code, sql)
      await assertUsable(connection)
    }
    const division = await connection.openPortal(
      "SELECT 1 / (3 - i) FROM generate_series(1,9) i",
      [],
    )
    assert.equal((await division.fetch(2)).rows.length, 2)
    assert.equal((await pgErrorOf(division.fetch(2))).code, "22012")
    // A failed statement does not pass for one that is done.
    assert.equal((await pgErrorOf(division.fetch(2))).code, "22012")
    await division.close()
    await assertUsable(connection)

    // These errors only come at the end of the transaction.
    const insert = "INSERT INTO late VALUES (1), (1) RETURNING id"
    const whole = await connection.openPortal(insert, [])
    assert.equal((await pgErrorOf(whole.fetch(10))).code, "23505")
    await assertUsable(connection)
    const part = await connection.openPortal(insert, [])
    assert.equal((await part.fetch(1)).rows.length, 1)
    assert.equal((await pgErrorOf(part.close())).code, "23505")
    await part.close()
    assert.equal(await readValue(connection, "SELECT count(*) FROM late"), "0")
  })
})

test("refuses wrong values and COPY", async () => {
  await connected(async (connection) => {
    const refusals: [sql: string, params: Value[], message: RegExp][] = [
      ["select $1::int", ["abc"], /^\$1: "abc" is not a valid integer\./],
      ["select $1::int", [], /needs 1 value, not 0\./],
      ["select 'a\0b'", [], /null character/],
      ["COPY orders TO STDOUT", [], /^COPY to or from the client is not supported yet\.$/],
      ["COPY orders FROM STDIN", [], /^COPY to or from the client is not supported yet\.$/],
    ]
    for (const [sql, params, message] of refusals) {
      const error = await errorOf(connection.openPortal(sql, params))
      assert.ok(error instanceof RefusedError, `${sql}: ${error}`)
      assert.match(error.message, message)
      await assertUsable(connection)
    }
  })
})

test("follows the state of the transaction", async () => {
  await connected(async (connection) => {
    await connection.query("BEGIN")
    const portal = await connection.openPortal("SELECT 1 / (2 - i) FROM generate_series(1,9) i", [])
    await portal.fetch(1)
    const states: TransactionState[] = [connection.transactionState]
    await pgErrorOf(portal.fetch(1))
    await portal.close()
    assert.equal((await pgErrorOf(connection.query("SELECT 1"))).code, "25P02")
    states.push(connection.transactionState)
    await connection.query("ROLLBACK")
    states.push(connection.transactionState)
    same(states, ["in-transaction", "failed", "idle"])
  })
})

test("a page can be cancelled, and has its own time limit", async () => {
  await connected(async (connection) => {
    // The first row comes at once, the second one after 30 seconds.
    const slow = "SELECT i, pg_sleep((i - 1) * 30) FROM generate_series(1, 3) i"
    const abort = new AbortController()
    const ways: ((portal: Portal) => Promise<unknown>)[] = [
      async (portal) => {
        const page = errorOf(portal.fetch(1))
        await pause(50)
        await connection.cancel()
        return page
      },
      async (portal) => {
        const page = errorOf(portal.fetch(1, { signal: abort.signal }))
        await pause(50)
        abort.abort()
        return page
      },
      // Already aborted.
      (portal) => errorOf(portal.fetch(1, { signal: abort.signal })),
      (portal) => errorOf(portal.fetch(1, { timeoutMs: 100 })),
      async (portal) => {
        const page = errorOf(portal.fetch(1))
        await pause(50)
        await portal.close()
        return page
      },
    ]
    for (const [index, stop] of ways.entries()) {
      const portal = await connection.openPortal(slow, [])
      assert.equal((await portal.fetch(1)).rows.length, 1)
      const started = Date.now()
      const error = await stop(portal)
      assert.ok(isCancelled(error), `${index}: ${error}`)
      await portal.close()
      await assertUsable(connection)
      // The page would take 30 seconds.
      assert.ok(Date.now() - started < timeLimit(1000))
    }
    // Between two pages nothing runs, so there is nothing to cancel.
    const portal = await connection.openPortal(numbers, [])
    await portal.fetch(1)
    await connection.cancel()
    same((await portal.fetch(1)).rows, [["2"]])
    await portal.close()
  })
})

test("opening can be cancelled, before its turn or while it runs", async () => {
  await connected(async (connection) => {
    const running = connection.query("SELECT pg_sleep(0.1)")
    const abort = new AbortController()
    const waiting = errorOf(connection.openPortal(numbers, [], { signal: abort.signal }))
    abort.abort()
    assert.ok(isCancelled(await waiting))
    await running
    const wait = "DO $$ BEGIN PERFORM pg_sleep(30); END $$"
    assert.ok(isCancelled(await errorOf(connection.openPortal(wait, [], { timeoutMs: 100 }))))
    await assertUsable(connection)
  })
})

test("the time limit of the server covers all the pages", async () => {
  await withConnection(
    targetWith(),
    async (connection) => {
      const read = await connection.openPortal(numbers, [])
      await read.fetch(1)
      await pause(500)
      assert.match((await pgErrorOf(read.fetch(1))).message, /statement timeout/)
      await assertUsable(connection)
    },
    { statementTimeoutMs: 300 },
  )
})

test("a connection that goes away ends the portal", async () => {
  await connected(async (connection) => {
    const portal = await connection.openPortal(numbers, [])
    await portal.fetch(1)
    const waiting = connectionErrorOf(connection.query("SELECT 1"))
    await connection.close()
    assert.equal((await connectionErrorOf(portal.fetch(1))).problem, "closed")
    assert.equal((await waiting).problem, "closed")
    await portal.close()
  })
  await connected(async (connection) => {
    const pid = await readValue(connection, "SELECT pg_backend_pid()")
    const portal = await connection.openPortal(numbers, [])
    await portal.fetch(1)
    db.psql(`SELECT pg_terminate_backend(${pid}, 5000)`)
    assert.equal((await connectionErrorOf(portal.fetch(1))).problem, "lost")
    await portal.close()
  })
})

test("the notices of a portal come as the server sends them, even before an error", async () => {
  await connected(async (connection) => {
    const heard: string[] = []
    const onNotice = ({ severity, message }: Notice) => {
      heard.push(`${severity} ${message}`)
    }
    const script = `DO $$ BEGIN RAISE NOTICE 'first'; RAISE WARNING 'second'; END $$`
    const done = await connection.openPortal(script, [], { onNotice })
    same(heard, ["NOTICE first", "WARNING second"])
    assert.equal(done.command, "DO")

    heard.length = 0
    const failing = `DO $$ BEGIN RAISE NOTICE 'before'; RAISE EXCEPTION 'broken'; END $$`
    assert.equal((await pgErrorOf(connection.openPortal(failing, [], { onNotice }))).code, "P0001")
    same(heard, ["NOTICE before"])
    await assertUsable(connection)
  })
})

test("the command of a portal is known once the statement is over", async () => {
  await connected(async (connection) => {
    const portal = await connection.openPortal("SELECT generate_series(1, 3)", [])
    await portal.fetch(2)
    assert.equal(portal.command, null)
    await portal.fetch(2)
    assert.equal(portal.command, "SELECT 3")

    const closed = await connection.openPortal("SELECT generate_series(1, 3)", [])
    await closed.fetch(2)
    await closed.close()
    assert.equal(closed.command, null)

    await connection.query("CREATE TEMP TABLE made (id int)")
    const inserted = await connection.openPortal("INSERT INTO made VALUES (1), (2)", [])
    assert.equal(inserted.command, "INSERT 0 2")
    // The server only counts the rows of the last page: one here, and none below.
    for (const [first, second] of [
      [2, 2],
      [3, 1],
    ] as const) {
      const returning = await connection.openPortal(
        "INSERT INTO made SELECT generate_series(1, 3) RETURNING id",
        [],
      )
      await returning.fetch(first)
      assert.equal(returning.command, null)
      await returning.fetch(second)
      assert.equal(returning.command, "INSERT 0 3")
    }
    assert.equal((await connection.openPortal("", [])).command, "")
  })
})
