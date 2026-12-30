// Tries to write on a session that can only read, by every way we know.
// `test/connection-native.int.test.ts` runs this file again as a native executable.
import assert from "node:assert/strict"
import { test } from "node:test"
import {
  connectionsTo,
  errorOf,
  pgErrorOf,
  readValue,
  same,
} from "../../test/helpers/connection.ts"
import { createTestDatabase } from "../../test/helpers/db.ts"
import type { Connection, TransactionState } from "../core/connection.ts"
import { PgError, RefusedError } from "../core/errors.ts"

const db = createTestDatabase()
const { targetWith, withConnection } = connectionsTo(db)
const readOnly = targetWith({ readOnly: true })

const wipe = "DELETE FROM newsletter_signups"

function untouched(): void {
  assert.equal(db.psql("SELECT count(*) FROM newsletter_signups"), "100")
}

async function refusalOf(promise: Promise<unknown>): Promise<string> {
  const error = await errorOf(promise)
  assert.ok(error instanceof RefusedError, String(error))
  return error.message
}

/** Checks that the session still works, still cannot write, and is not left in a transaction. */
async function stillReads(connection: Connection): Promise<void> {
  assert.equal(connection.transactionState, "idle")
  assert.equal(await readValue(connection, "SELECT 'usable'"), "usable")
  assert.equal((await pgErrorOf(connection.query(wipe))).code, "25006")
  assert.equal(connection.transactionState, "idle")
}

test("writes fail with 25006, however they are sent", async () => {
  await withConnection(readOnly, async (connection) => {
    for (const sql of [
      "INSERT INTO newsletter_signups SELECT * FROM newsletter_signups",
      "UPDATE customers SET id = id",
      wipe,
      "TRUNCATE newsletter_signups",
      "CREATE TABLE made (id int)",
      "WITH gone AS (DELETE FROM newsletter_signups RETURNING *) SELECT * FROM gone",
      "SELECT nextval('orders_id_seq')",
      `DO $$ BEGIN ${wipe}; END $$`,
    ]) {
      assert.equal((await pgErrorOf(connection.query(sql))).code, "25006", sql)
      assert.equal((await pgErrorOf(connection.execute(sql, []))).code, "25006", sql)
      const portal = connection.openPortal(sql, []).then((opened) => opened.fetch(1))
      assert.equal((await pgErrorOf(portal)).code, "25006", sql)
    }
    await stillReads(connection)
  })
  untouched()
})

test("what would lift it is refused before it is sent, alone or among others", async () => {
  await withConnection(readOnly, async (connection) => {
    for (const sql of [
      "SET default_transaction_read_only = off",
      "RESET default_transaction_read_only",
      "SET transaction_read_only = off",
      "SET TRANSACTION READ WRITE",
      "BEGIN READ WRITE",
      "START TRANSACTION READ WRITE",
      "SET SESSION CHARACTERISTICS AS TRANSACTION READ WRITE",
      "SET ROLE postuisql",
      "SET SESSION AUTHORIZATION postuisql",
    ]) {
      assert.match(await refusalOf(connection.query(sql)), /can only read/)
      assert.match(await refusalOf(connection.execute(sql, [])), /can only read/)
      assert.match(await refusalOf(connection.openPortal(sql, [])), /can only read/)
      const among = `SELECT set_config('postuisql.ran', 'yes', false); ${sql}; ${wipe}`
      assert.match(await refusalOf(connection.query(among)), /can only read/)
      assert.match(await refusalOf(connection.query(`BEGIN; ${sql}; ${wipe}; COMMIT`)), /only read/)
    }
    // Nothing of those texts ran.
    assert.equal(await readValue(connection, "SELECT current_setting('postuisql.ran', true)"), null)
    await stillReads(connection)
  })
  untouched()
})

test("a DO block that tries to lift it is refused by the server", async () => {
  await withConnection(readOnly, async (connection) => {
    const attempts: [string, string][] = [
      [`SET TRANSACTION READ WRITE; ${wipe};`, "25001"],
      [`SET default_transaction_read_only = off; COMMIT; ${wipe};`, "2D000"],
      [`COMMIT; SET TRANSACTION READ WRITE; ${wipe};`, "2D000"],
      [`SET default_transaction_read_only = off; ${wipe};`, "25006"],
    ]
    for (const [body, code] of attempts) {
      const sql = `DO $$ BEGIN ${body} END $$`
      assert.equal((await pgErrorOf(connection.query(sql))).code, code, sql)
      assert.equal((await pgErrorOf(connection.execute(sql, []))).code, code, sql)
      assert.equal((await pgErrorOf(connection.openPortal(sql, []))).code, code, sql)
      await stillReads(connection)
      await connection.query("BEGIN")
      assert.equal((await pgErrorOf(connection.query(sql))).code, code, sql)
      await connection.query("ROLLBACK")
    }
  })
  untouched()
})

test("changing the default through a function has no effect", async () => {
  const lift = "SELECT set_config('default_transaction_read_only', 'off', false)"
  await withConnection(readOnly, async (connection) => {
    await connection.query(lift)
    assert.equal(await readValue(connection, "SHOW default_transaction_read_only"), "off")
    await stillReads(connection)
    for (const sql of [
      `${lift}; COMMIT; ${wipe}`,
      `${lift}; BEGIN; ${wipe}; COMMIT`,
      `BEGIN; ${lift}; COMMIT AND CHAIN; ${wipe}; COMMIT`,
      `BEGIN ISOLATION LEVEL SERIALIZABLE; ${wipe}; COMMIT`,
      `START TRANSACTION; ${wipe}; COMMIT`,
    ]) {
      assert.equal((await pgErrorOf(connection.query(sql))).code, "25006", sql)
      await connection.query("ROLLBACK")
    }
    await connection.execute("BEGIN", [])
    assert.equal((await pgErrorOf(connection.execute(wipe, []))).code, "25006")
    await connection.query("ROLLBACK")
    await connection.openPortal("BEGIN", [])
    assert.equal((await pgErrorOf(connection.openPortal(wipe, []))).code, "25006")
    await connection.query("ROLLBACK")
    const now = "SELECT set_config('transaction_read_only', 'off', true)"
    assert.equal((await pgErrorOf(connection.query(now))).code, "25001")
    await stillReads(connection)
  })
  untouched()
})

test("DISCARD ALL and RESET ALL do not lift it", async () => {
  await withConnection(readOnly, async (connection) => {
    assert.equal((await pgErrorOf(connection.query("DISCARD ALL"))).code, "25001")
    await stillReads(connection)
    await connection.query("RESET ALL")
    assert.equal(await readValue(connection, "SHOW default_transaction_read_only"), "on")
    await stillReads(connection)
  })
  untouched()
})

test("a server that ends strings elsewhere than we do cannot hide a statement", async () => {
  await withConnection(readOnly, async (connection) => {
    await connection.query("SET standard_conforming_strings = off")
    // We see one string up to the end. For the server it ends before the first semicolon.
    const hidden = `SELECT '\\''; COMMIT; SET TRANSACTION READ WRITE; ${wipe}; --'`
    for (const run of [
      () => connection.query(hidden),
      () => connection.execute(hidden, []),
      () => connection.openPortal(hidden, []),
    ]) {
      const error = await errorOf(run())
      assert.ok(error instanceof PgError, String(error))
      assert.equal(error.code, "42601")
      assert.match(error.message, /cannot insert multiple commands/)
    }
    await stillReads(connection)
  })
  untouched()
})

test("reading works as on another session", async () => {
  await withConnection(readOnly, async (connection) => {
    const results = await connection.query(
      "SET LOCAL search_path = audit; SHOW search_path; SELECT 1 AS n, 'a'; VALUES (1), (2);",
    )
    same(
      results.map(({ command, rows }) => [command, rows.length]),
      [
        ["SET", 0],
        ["SHOW", 1],
        ["SELECT 1", 1],
        ["SELECT 2", 2],
      ],
    )
    same(results[1]?.rows, [["audit"]])
    same(
      results[2]?.fields.map(({ name, typeOid }) => [name, typeOid]),
      [
        ["n", 23],
        ["?column?", 25],
      ],
    )
    assert.notEqual(await readValue(connection, "SHOW search_path"), "audit")
    await connection.query("SET search_path = audit")
    assert.equal(await readValue(connection, "SHOW search_path"), "audit")
    await connection.query("RESET search_path")
    same(await connection.query(" -- nothing\n;"), [
      { fields: [], rows: [], command: "", rowCount: null, notices: [] },
    ])
    same((await connection.execute("SELECT $1::int + 1", ["41"])).rows, [["42"]])
    const [warned] = await connection.query("COMMIT")
    assert.equal(warned?.notices[0]?.message, "there is no transaction in progress")

    const portal = await connection.openPortal("SELECT generate_series(1, $1::int)", ["5"])
    assert.equal(connection.transactionState, "idle")
    same(await portal.fetch(2), { rows: [["1"], ["2"]], done: false })
    await portal.close()
    await stillReads(connection)
  })
})

test("an error keeps its place in the whole text", async () => {
  await withConnection(readOnly, async (connection) => {
    const sql = "SELECT 'é😀'; SELECT nope"
    const here = await pgErrorOf(connection.query(sql))
    assert.equal(here.position, 21)
    await withConnection(targetWith(), async (other) => {
      assert.equal((await pgErrorOf(other.query(sql))).position, here.position)
    })
    assert.equal((await pgErrorOf(connection.execute("  SELECT nope", []))).position, 10)
    await stillReads(connection)
  })
})

test("transactions of the user read, follow their state and end", async () => {
  await withConnection(readOnly, async (connection) => {
    const states: TransactionState[] = []
    const run = async (sql: string) => {
      await connection.query(sql)
      states.push(connection.transactionState)
    }
    await run("BEGIN ISOLATION LEVEL REPEATABLE READ")
    assert.equal(await readValue(connection, "SHOW transaction_isolation"), "repeatable read")
    await run("SAVEPOINT a")
    await pgErrorOf(connection.query("SELECT nope"))
    states.push(connection.transactionState)
    await run("ROLLBACK TO a; RELEASE a")
    await run("COMMIT")
    same(states, ["in-transaction", "in-transaction", "failed", "in-transaction", "idle"])
    await stillReads(connection)
  })
})

test("a statement can be cancelled or time out, and leaves no transaction behind", async () => {
  await withConnection(readOnly, async (connection) => {
    const slow = "SELECT 1; SELECT pg_sleep(30)"
    assert.equal((await pgErrorOf(connection.query(slow, { timeoutMs: 100 }))).code, "57014")
    await stillReads(connection)
    const abort = new AbortController()
    const portal = await connection.openPortal("SELECT pg_sleep(30)", [])
    setTimeout(() => abort.abort(), 50)
    assert.equal((await pgErrorOf(portal.fetch(1, { signal: abort.signal }))).code, "57014")
    await stillReads(connection)
  })
})
