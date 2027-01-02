import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { ConnectionError, isCancelled, PgError, type Transaction } from "../index.ts"
import { computedField, createShopDatabase, FakeConnection, sampleProfiles } from "./index.ts"

const [writable, , readOnly] = sampleProfiles
assert.ok(writable && readOnly)

function connect(target = writable) {
  return new FakeConnection(createShopDatabase(), target as NonNullable<typeof target>)
}

/** Runs a statement and returns its rows. */
async function rowsOf(sql: string, ...params: (string | null)[]) {
  return (await connect().execute(sql, params)).rows
}

function failsWith(code: string, position?: number) {
  return (error: unknown) => {
    assert.ok(error instanceof PgError, String(error))
    assert.equal(error.code, code, error.message)
    if (position !== undefined) {
      assert.equal(error.position, position)
    }
    return true
  }
}

test("describes the types of the shop", () => {
  assert.deepEqual(
    connect().types.map(({ kind, name }) => [kind, name]),
    [
      ["enum", "order_status"],
      ["enum", "product_category"],
    ],
  )
})

const lost = (error: unknown) => error instanceof ConnectionError && error.problem === "lost"

describe("SELECT", () => {
  test("reads every seed table, with or without its schema", async () => {
    const connection = connect()
    for (const { relation, rows } of connection.database.tables) {
      const result = await connection.execute(
        `SELECT * FROM ${relation.schema}.${relation.name};`,
        [],
      )
      assert.equal(result.rows.length, rows.length)
      assert.equal(result.command, `SELECT ${rows.length}`)
      assert.deepEqual(
        result.fields.map((field) => [
          field.name,
          field.typeOid,
          field.tableOid,
          field.columnNumber,
        ]),
        relation.columns.map((column) => [
          column.name,
          column.typeOid,
          relation.oid,
          column.number,
        ]),
      )
    }
    assert.equal((await connection.execute("select * from orders", [])).rows.length, 64)
    assert.equal((await connection.execute('TABLE "orders"', [])).rows.length, 64)
  })

  test("reports type modifiers as the server does", async () => {
    const { fields } = await connect().execute("select total, currency, id from orders", [])
    assert.deepEqual(
      fields.map((field) => field.typeModifier),
      [655366, 7, -1],
    )
  })

  test("returns a window", async () => {
    const all = await rowsOf("SELECT * FROM audit.events")
    assert.deepEqual(
      await rowsOf("SELECT * FROM audit.events LIMIT 200 OFFSET 4900"),
      all.slice(4900),
    )
    assert.deepEqual(
      await rowsOf("SELECT * FROM (SELECT * FROM audit.events) AS q LIMIT $1 OFFSET $2", "3", "10"),
      all.slice(10, 13),
    )
  })

  test("counts", async () => {
    assert.deepEqual(await rowsOf("SELECT count(*) FROM audit.events"), [["5000"]])
    assert.deepEqual(await rowsOf("select count(*) from (select id from orders limit 5) q"), [
      ["5"],
    ])
  })

  test("filters", async () => {
    const statuses = (await rowsOf("select status from orders")).map(([status]) => status)
    const count = (status: string) => statuses.filter((one) => one === status).length
    const matching = async (where: string, ...params: (string | null)[]) =>
      (await rowsOf(`select * from orders where ${where}`, ...params)).length

    assert.ok(count("paid") > 0 && count("pending") > 0)
    assert.equal(await matching("status = 'paid'"), count("paid"))
    assert.equal(await matching("status = $1::order_status", "paid"), count("paid"))
    assert.equal(await matching("status <> 'paid'"), 64 - count("paid"))
    assert.equal(await matching("not (status = 'paid')"), 64 - count("paid"))
    assert.equal(await matching("status in ('paid', 'pending')"), count("paid") + count("pending"))
    assert.equal(
      await matching("status = 'paid' or status = 'pending'"),
      count("paid") + count("pending"),
    )
    assert.equal(await matching("status like 'p%d'"), count("paid"))
    assert.equal(await matching("status ilike 'PAID'"), count("paid"))
    assert.equal(await matching("id >= 1010 and id < 1020"), 10)
    assert.equal(await matching("shipped_at is not null"), count("shipped") + count("refunded"))
    assert.equal(await matching("shipped_at = null"), 0)
    assert.equal(await matching("status = $1", null), 0)
  })

  test("compares numbers as numbers and booleans as booleans", async () => {
    const total = (await rowsOf("select total from orders where total > 99.5")).map(([one]) =>
      Number(one),
    )
    assert.ok(total.length > 0 && total.every((one) => one > 99.5))
    assert.deepEqual(
      await rowsOf("select id from customers where vip"),
      await rowsOf("select id from customers where vip = true"),
    )
  })

  test("sorts, with nulls where the server puts them", async () => {
    const totals = await rowsOf("select total from orders order by total desc")
    const numbers = totals.map(([total]) => Number(total))
    assert.deepEqual(
      numbers,
      numbers.toSorted((a, b) => b - a),
    )
    const shipped = (sql: string) => rowsOf(`select shipped_at from orders order by ${sql}`)
    assert.equal((await shipped("shipped_at")).at(-1)?.[0], null)
    assert.equal((await shipped("1 desc"))[0]?.[0], null)
    assert.notEqual((await shipped("shipped_at desc nulls last"))[0]?.[0], null)
  })

  test("renames columns and adds constants, which have no source", async () => {
    const { fields, rows } = await connect().execute(
      "select o.id as order_id, 1 as one from public.orders o where o.id = 1001",
      [],
    )
    assert.deepEqual(rows, [["1001", "1"]])
    assert.deepEqual(
      fields.map((field) => [field.name, field.tableOid, field.columnNumber]),
      [
        ["order_id", 16520, 1],
        ["one", 0, 0],
      ],
    )
    assert.deepEqual(await rowsOf("select 1 as n, 'it''s', null, true"), [["1", "it's", null, "t"]])
  })

  test("reports mistakes with their position", async () => {
    await assert.rejects(rowsOf("select * from nope"), failsWith("42P01", 15))
    await assert.rejects(rowsOf("select nope from orders"), failsWith("42703", 8))
    await assert.rejects(rowsOf("select * from orders where x.id = 1"), failsWith("42P01", 28))
    await assert.rejects(rowsOf("SELCT 1"), failsWith("42601", 1))
    await assert.rejects(rowsOf("select id from orders where id ="), failsWith("42601", 33))
    await assert.rejects(rowsOf("select * from orders where id = $1"), failsWith("08P01"))
  })

  test("says when it does not understand", async () => {
    await assert.rejects(
      rowsOf("select * from orders o join customers c on c.id = o.customer_id"),
      failsWith("0A000", 24),
    )
    await assert.rejects(rowsOf("select max(id) from orders"), failsWith("0A000"))
    await assert.rejects(rowsOf("update orders set total = 1"), failsWith("0A000"))
  })
})

describe("prepared answers", () => {
  test("respond is used whatever the layout, also inside a window", async () => {
    const connection = connect()
    const answer = { fields: [computedField("n", 23)], rows: [["1"], ["2"], ["3"]] }
    connection.database.respond("WITH t AS (SELECT 1) SELECT * FROM t", answer)
    const result = await connection.execute("with t as (select 1)\n-- why\nselect * from t;", [])
    assert.deepEqual(result.rows, answer.rows)
    assert.equal(result.command, "SELECT 3")
    assert.equal(result.rowCount, 3)
    const window = await connection.execute(
      "SELECT * FROM (with t as (select 1) select * from t) q LIMIT 1 OFFSET 1",
      [],
    )
    assert.deepEqual(window.rows, [["2"]])
  })

  test("respond gives the outcome of a write", async () => {
    const connection = connect()
    connection.database.respond("DELETE FROM orders", { command: "DELETE 64" })
    const result = await connection.execute("delete from orders", [])
    assert.deepEqual([result.command, result.rowCount, result.fields], ["DELETE 64", 64, []])
  })

  test("failNext raises the given error once", async () => {
    const connection = connect()
    const error = new PgError({ severity: "ERROR", code: "42501", message: "permission denied" })
    connection.failNext(error)
    await assert.rejects(connection.query("select * from orders"), (raised) => raised === error)
    assert.equal((await connection.query("select * from orders")).length, 1)
  })

  test("failOn raises the given error for the statements that contain a text", async () => {
    const connection = connect()
    const error = new PgError({ severity: "ERROR", code: "42501", message: "permission denied" })
    connection.database.failOn("customers", error)
    await assert.rejects(connection.query("select * from customers"), (raised) => raised === error)
    await assert.rejects(connection.query("select * from customers"), (raised) => raised === error)
    assert.equal((await connection.query("select * from orders")).length, 1)
  })
})

describe("query", () => {
  test("returns one result per statement", async () => {
    const results = await connect().query("select 1; select * from products;")
    assert.deepEqual(
      results.map((result) => result.command),
      ["SELECT 1", "SELECT 8"],
    )
  })

  test("accepts an empty text", async () => {
    const [result, ...others] = await connect().query(" -- nothing\n")
    assert.deepEqual([result?.command, result?.rowCount, others], ["", null, []])
  })

  test("execute refuses several statements", async () => {
    await assert.rejects(connect().execute("select 1; select 2", []), failsWith("42601"))
  })
})

describe("transactions", () => {
  test("the state follows BEGIN, an error and ROLLBACK", async () => {
    const connection = connect()
    assert.equal(connection.transactionState, "idle")
    await connection.query("BEGIN")
    assert.equal(connection.transactionState, "in-transaction")
    await assert.rejects(connection.query("select nope"), PgError)
    assert.equal(connection.transactionState, "failed")
    await assert.rejects(connection.query("select 1"), failsWith("25P02"))
    const [result] = await connection.query("COMMIT")
    assert.equal(result?.command, "ROLLBACK")
    assert.equal(connection.transactionState, "idle")
  })

  test("writes are refused when the profile or the transaction is read-only", async () => {
    await assert.rejects(connect(readOnly).query("DELETE FROM orders"), failsWith("25006"))
    const connection = connect()
    connection.database.respond("DELETE FROM orders", { command: "DELETE 64" })
    await connection.query("BEGIN TRANSACTION READ ONLY")
    await assert.rejects(connection.query("DELETE FROM orders"), failsWith("25006"))
    await connection.query("ROLLBACK")
    assert.equal((await connection.query("DELETE FROM orders"))[0]?.command, "DELETE 64")
  })
})

describe("portals", () => {
  test("give the rows in pages", async () => {
    const portal = await connect().openPortal("select id from products", [])
    assert.equal(portal.fields[0]?.name, "id")
    const pages = [await portal.fetch(3), await portal.fetch(3), await portal.fetch(3)]
    assert.deepEqual(
      pages.map((page) => [page.rows.length, page.done]),
      [
        [3, false],
        [3, false],
        [2, true],
      ],
    )
    assert.deepEqual(await portal.fetch(3), { rows: [], done: true })
  })

  test("give the notices when they open, and the command once they are done", async () => {
    const connection = connect()
    const notice = { severity: "NOTICE", code: "00000", message: "Hi.", detail: null, hint: null }
    connection.database.respond("DO 'x'", { command: "DO", notices: [notice] })
    const heard: string[] = []
    const script = await connection.openPortal("DO 'x'", [], {
      onNotice: ({ message }) => heard.push(message),
    })
    assert.deepEqual([heard, script.command], [["Hi."], "DO"])
    await script.close()

    const portal = await connection.openPortal("select id from products", [])
    await portal.fetch(7)
    assert.equal(portal.command, null)
    await portal.fetch(7)
    assert.match(portal.command ?? "", /^SELECT /)
  })

  test("keep the other statements waiting until they are closed", async () => {
    const connection = connect()
    const portal = await connection.openPortal("select * from orders", [])
    let finished = false
    const other = connection.query("select 1").then(() => {
      finished = true
    })
    await portal.fetch(1)
    assert.equal(finished, false)
    await portal.close()
    await other
    assert.equal(finished, true)
  })

  test("release the connection when the statement or a page fails", async () => {
    const connection = connect()
    await assert.rejects(connection.openPortal("select * from nope", []), failsWith("42P01"))
    const portal = await connection.openPortal("select * from orders", [])
    connection.failNext(
      new PgError({ severity: "ERROR", code: "22012", message: "division by zero" }),
    )
    await assert.rejects(portal.fetch(1), failsWith("22012"))
    assert.equal((await connection.query("select 1")).length, 1)
  })
})

describe("cancelling and closing", () => {
  test("cancel stops the running statement and lets the next one run", async () => {
    const connection = connect()
    connection.pause()
    const running = connection.query("select * from orders")
    const next = connection.query("select 1")
    await new Promise(setImmediate)
    assert.deepEqual(connection.statements, ["select * from orders"])
    await connection.cancel()
    await assert.rejects(running, isCancelled)
    connection.resume()
    assert.equal((await next).length, 1)
  })

  test("cancel does nothing when no statement runs", async () => {
    const connection = connect()
    await connection.cancel()
    assert.equal((await connection.query("select 1")).length, 1)
  })

  test("a signal cancels its own statement, even before its turn", async () => {
    const connection = connect()
    connection.pause()
    const first = connection.query("select 1")
    const abort = new AbortController()
    const second = connection.query("select 2", { signal: abort.signal })
    const third = connection.query("select 3")
    abort.abort()
    await assert.rejects(second, isCancelled)
    connection.resume()
    await Promise.all([first, third])
    assert.deepEqual(connection.statements, ["select 1", "select 3"])
    await assert.rejects(connection.query("select 4", { signal: abort.signal }), isCancelled)
  })

  test("close rejects what is running, waiting and new", async () => {
    const connection = connect()
    connection.pause()
    const running = connection.query("select 1")
    const waiting = connection.query("select 2")
    const closed = (error: unknown) =>
      error instanceof ConnectionError && error.problem === "closed"
    await Promise.all([
      assert.rejects(running, closed),
      assert.rejects(waiting, closed),
      new Promise(setImmediate).then(() => connection.close()),
    ])
    assert.equal(connection.closed, true)
    await assert.rejects(connection.query("select 3"), closed)
    await connection.close()
  })

  test("drop looks like a lost server, and the next call connects again", async () => {
    const connection = connect()
    const portal = await connection.openPortal("select * from orders", [])
    const waiting = connection.query("select 1")
    connection.drop()
    await assert.rejects(portal.fetch(1), lost)
    await assert.rejects(waiting, lost)
    assert.equal(connection.closed, false)
    assert.equal(connection.reconnections, 0)
    assert.equal((await connection.query("select 1")).length, 1)
    assert.equal((await connection.query("select 1")).length, 1)
    assert.equal(connection.reconnections, 1)
    await assert.rejects(portal.fetch(1), lost)
  })

  test("each session has a number of its own, also after a drop", async () => {
    const database = createShopDatabase()
    const { target } = connect()
    const first = new FakeConnection(database, target)
    const second = new FakeConnection(database, target)
    assert.deepEqual([first.sessionId, second.sessionId], [1, 2])
    first.drop()
    await first.query("select 1")
    assert.deepEqual([first.sessionId, second.sessionId], [3, 2])
  })

  test("drop in a transaction is told once before anything else runs", async () => {
    const connection = connect()
    await connection.query("begin")
    connection.drop()
    assert.equal(connection.transactionState, "idle")
    await assert.rejects(connection.query("select 1"), /The transaction that was open is rolled/)
    assert.equal((await connection.query("select 1")).length, 1)
  })
})

describe("transaction", () => {
  test("commits when the callback returns, and keeps the others waiting", async () => {
    const connection = connect()
    const work = connection.transaction(async (transaction) => {
      assert.equal(connection.transactionState, "in-transaction")
      const { rows } = await transaction.execute("select 1", [])
      return rows.length
    })
    const after = connection.query("select 2")
    assert.equal(await work, 1)
    await after
    assert.deepEqual(connection.statements, ["BEGIN", "select 1", "COMMIT", "select 2"])
    assert.equal(connection.transactionState, "idle")
  })

  test("rolls back when the callback throws or hides an error", async () => {
    const connection = connect()
    const mine = new Error("mine")
    await assert.rejects(
      connection.transaction(async () => {
        throw mine
      }),
      mine,
    )
    assert.deepEqual(connection.statements, ["BEGIN", "ROLLBACK"])
    await assert.rejects(
      connection.transaction(async (transaction) => {
        await transaction.query("select * from nope").catch(() => {})
      }),
      failsWith("42P01"),
    )
    assert.equal(connection.transactionState, "idle")
  })

  test("refuses to nest, to be ended by a statement and to be used after its end", async () => {
    const connection = connect()
    const kept: Transaction[] = []
    await connection.transaction(async (transaction) => {
      kept.push(transaction)
      await assert.rejects(transaction.query("select 1; commit"), /COMMIT is refused here/)
      // Left open on purpose, the second one still waiting for its turn.
      await transaction.openPortal("select * from orders", [])
      void transaction.openPortal("select * from orders", [])
    })
    await assert.rejects(async () => kept[0]?.query("select 1"), /is over/)
    await connection.query("begin")
    await assert.rejects(
      connection.transaction(async () => {}),
      /already open/,
    )
  })

  test("can be read-only, and fails when the connection drops", async () => {
    const connection = connect()
    const write = connection.transaction((transaction) => transaction.query("delete from orders"), {
      readOnly: true,
    })
    await assert.rejects(write, failsWith("25006"))
    const cut = connection.transaction(async (transaction) => {
      connection.drop()
      await transaction.query("select 1")
    })
    await assert.rejects(cut, lost)
    assert.equal((await connection.query("select 1")).length, 1)
  })
})
