// `test/connection-native.int.test.ts` runs this file again as a native executable.
import assert from "node:assert/strict"
import { test } from "node:test"
import {
  connectionErrorOf,
  connectionsTo,
  errorOf,
  pgErrorOf,
  readValue,
  same,
  sent,
} from "../../test/helpers/connection.ts"
import { createTestDatabase } from "../../test/helpers/db.ts"
import type { Portal, Transaction } from "../core/connection.ts"
import { RefusedError } from "../core/errors.ts"

const db = createTestDatabase()
db.psql(`
  CREATE TABLE notes (id int PRIMARY KEY, text text);
  CREATE TABLE links (note int REFERENCES notes DEFERRABLE INITIALLY DEFERRED)`)
const { targetWith, withConnection } = connectionsTo(db)

function notes(): string {
  return db.psql("SELECT coalesce(string_agg(id::text, ' ' ORDER BY id), '') FROM notes")
}

async function refusalOf(promise: Promise<unknown>): Promise<string> {
  const error = await errorOf(promise)
  assert.ok(error instanceof RefusedError, String(error))
  return error.message
}

test("commits when the callback returns, and gives its value", async () => {
  await withConnection(targetWith(), async (connection) => {
    const count = await connection.transaction(async (transaction) => {
      await transaction.execute("INSERT INTO notes VALUES ($1, $2)", ["1", "one"])
      await transaction.query("INSERT INTO notes VALUES (2); INSERT INTO notes VALUES (3)")
      assert.equal(connection.transactionState, "in-transaction")
      assert.equal(notes(), "")
      const { rows } = await transaction.execute("SELECT count(*) FROM notes", [])
      return rows[0]?.[0]
    })
    assert.equal(count, "3")
    assert.equal(connection.transactionState, "idle")
    assert.equal(notes(), "1 2 3")
    await connection.query("TRUNCATE notes CASCADE")
  })
})

test("rolls back when the callback throws, and rejects with what it threw", async () => {
  await withConnection(targetWith(), async (connection) => {
    const mine = new RefusedError("mine")
    const error = await errorOf(
      connection.transaction(async (transaction) => {
        await transaction.query("INSERT INTO notes VALUES (1)")
        throw mine
      }),
    )
    assert.ok(error instanceof RefusedError && error.message === "mine", String(error))
    const duplicate = await pgErrorOf(
      connection.transaction(async (transaction) => {
        await transaction.query("INSERT INTO notes VALUES (1)")
        await transaction.query("INSERT INTO notes VALUES (1)")
      }),
    )
    same([duplicate.code, duplicate.constraint], ["23505", "notes_pkey"])
    assert.equal(connection.transactionState, "idle")
    assert.equal(notes(), "")
  })
})

test("an error that the callback hides still undoes everything, and is reported", async () => {
  await withConnection(targetWith(), async (connection) => {
    const hidden = await pgErrorOf(
      connection.transaction(async (transaction) => {
        await transaction.query("INSERT INTO notes VALUES (1)")
        await errorOf(transaction.query("SELECT nope"))
        await errorOf(transaction.query("SELECT 1"))
      }),
    )
    assert.equal(hidden.code, "42703")
    const inPortal = await pgErrorOf(
      connection.transaction(async (transaction) => {
        const portal = await transaction.openPortal(
          "SELECT 1 / (3 - i) FROM generate_series(1, 5) i",
          [],
        )
        await errorOf(portal.fetch(10))
      }),
    )
    assert.equal(inPortal.code, "25P02")
    assert.equal(connection.transactionState, "idle")
    assert.equal(notes(), "")
  })
})

test("an error at the commit is reported", async () => {
  await withConnection(targetWith(), async (connection) => {
    const error = await pgErrorOf(
      connection.transaction((transaction) => transaction.query("INSERT INTO links VALUES (9)")),
    )
    assert.equal(error.code, "23503")
    assert.equal(connection.transactionState, "idle")
    assert.equal(db.psql("SELECT count(*) FROM links"), "0")
  })
})

test("other calls wait for the end of the transaction", async () => {
  await withConnection(targetWith(), async (connection) => {
    const states: string[] = []
    const work = connection.transaction(async (transaction) => {
      await transaction.query("SELECT pg_sleep(0.05)")
      states.push("first")
    })
    const other = connection.query("SELECT 1").then(() => states.push("other"))
    const second = connection.transaction(async () => {
      states.push("second")
    })
    await Promise.all([work, other, second])
    same(states, ["first", "other", "second"])
  })
})

test("does not nest, and cannot be ended by a statement", async () => {
  await withConnection(targetWith(), async (connection) => {
    await connection.query("BEGIN")
    const nested = connection.transaction(async () => {})
    assert.match(await refusalOf(nested), /already open in this session/)
    assert.equal(connection.transactionState, "in-transaction")
    await connection.query("ROLLBACK")

    await connection.transaction(async (transaction) => {
      for (const sql of ["COMMIT", "ROLLBACK", "BEGIN", "SAVEPOINT a", "PREPARE TRANSACTION 'a'"]) {
        const message = /is refused here: these statements already run in one transaction/
        assert.match(await refusalOf(transaction.query(`SELECT 1; ${sql}`)), message)
        assert.match(await refusalOf(transaction.execute(sql, [])), message)
        assert.match(await refusalOf(transaction.openPortal(sql, [])), message)
      }
    })
  })
})

test("waits for the calls left running, closes the portal left open, then is over", async () => {
  await withConnection(targetWith(), async (connection) => {
    const kept: Transaction[] = []
    const portals: Portal[] = []
    await connection.transaction(async (transaction) => {
      kept.push(transaction)
      portals.push(await transaction.openPortal("SELECT generate_series(1, 1000)", []))
      await portals[0]?.fetch(1)
    })
    same(await portals[0]?.fetch(1), { rows: [], done: true })
    await connection.transaction(async (transaction) => {
      void transaction.query("SELECT pg_sleep(0.05); INSERT INTO notes VALUES (7)")
      void transaction.openPortal("SELECT generate_series(1, 1000)", [])
    })
    assert.equal(notes(), "7")
    for (const transaction of kept) {
      assert.match(await refusalOf(transaction.query("SELECT 1")), /is over/)
    }
    await connection.query("TRUNCATE notes CASCADE")
  })
})

test("cancelling a statement undoes the transaction", async () => {
  await withConnection(targetWith(), async (connection) => {
    const work = pgErrorOf(
      connection.transaction(async (transaction) => {
        await transaction.query("INSERT INTO notes VALUES (1)")
        setTimeout(() => void connection.cancel(), 50)
        await transaction.query("SELECT pg_sleep(30)")
      }),
    )
    assert.equal((await work).code, "57014")
    assert.equal(connection.transactionState, "idle")
    assert.equal(notes(), "")

    const abort = new AbortController()
    abort.abort()
    const early = connection.transaction(async () => {}, { signal: abort.signal })
    assert.equal((await pgErrorOf(early)).code, "57014")
    assert.equal(await readValue(connection, "SELECT 1"), "1")
  })
})

test("a call cancelled before its turn is never sent, and undoes the others", async () => {
  await withConnection(targetWith(), async (connection) => {
    await connection.query("CREATE TEMP SEQUENCE skipped")
    const abort = new AbortController()
    const work = pgErrorOf(
      connection.transaction(async (transaction) => {
        const first = transaction.query("INSERT INTO notes VALUES (1); SELECT pg_sleep(0.1)")
        const second = errorOf(
          transaction.query("SELECT nextval('skipped')", { signal: abort.signal }),
        )
        await sent()
        abort.abort()
        await first
        throw await second
      }),
    )
    assert.equal((await work).code, "57014")
    assert.equal(notes(), "")
    // A rollback does not give back the number that a sequence gave.
    assert.equal(await readValue(connection, "SELECT is_called FROM skipped"), "f")
  })
})

test("a read-only transaction refuses writes and what would lift it", async () => {
  for (const target of [targetWith(), targetWith({ readOnly: true })]) {
    await withConnection(target, async (connection) => {
      const options = { readOnly: !target.readOnly }
      const attempt = (sql: string) =>
        errorOf(connection.transaction((transaction) => transaction.query(sql), options))
      const write = "INSERT INTO notes VALUES (1)"
      assert.equal((await pgErrorOf(Promise.reject(await attempt(write)))).code, "25006")
      const lift = await attempt(`SET TRANSACTION READ WRITE; ${write}`)
      assert.ok(lift instanceof RefusedError, String(lift))
      const rows = await connection.transaction(async (transaction) => {
        const portal = await transaction.openPortal("SELECT generate_series(1, 3)", [])
        const page = await portal.fetch(10)
        return page.rows.length
      }, options)
      assert.equal(rows, 3)
      assert.equal(connection.transactionState, "idle")
    })
  }
  assert.equal(notes(), "")
  // The next transaction of a session that can write is not affected.
  await withConnection(targetWith(), async (connection) => {
    await connection.transaction(async (transaction) => transaction.query("SELECT 1"), {
      readOnly: true,
    })
    await connection.query("INSERT INTO notes VALUES (1); TRUNCATE notes CASCADE")
  })
})

test("a connection that drops fails the transaction", async () => {
  await withConnection(targetWith(), async (connection) => {
    const pid = await readValue(connection, "SELECT pg_backend_pid()")
    const error = await connectionErrorOf(
      connection.transaction(async (transaction) => {
        await transaction.query("INSERT INTO notes VALUES (1)")
        db.psql(`SELECT pg_terminate_backend(${pid}, 5000)`)
      }),
    )
    assert.equal(error.problem, "lost")
    assert.equal(notes(), "")
  })
})
