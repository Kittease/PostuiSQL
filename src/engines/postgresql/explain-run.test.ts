import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { describe, test } from "node:test"
import { computedField, createShopDatabase, FakeConnection } from "../../core/fakes/index.ts"
import { isCancelled, PgError, RefusedError } from "../../core/index.ts"
import { PlanFormatError } from "./explain.ts"
import { positionInStatement, readPlan } from "./explain-run.ts"

const text = readFileSync(
  new URL("../../../test/fixtures/explain/hash-join.json", import.meta.url),
  "utf8",
)
const measured = "EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) delete from orders"
const planned = "EXPLAIN (FORMAT JSON) delete from orders"

function connect(answer: string | null = text): FakeConnection {
  const database = createShopDatabase()
  for (const sql of [measured, planned]) {
    database.respond(sql, { fields: [computedField("QUERY PLAN", 114)], rows: [[answer]] })
  }
  for (const sql of ["savepoint postuisql_explain", "release savepoint postuisql_explain"]) {
    database.respond(sql, { command: sql })
  }
  return new FakeConnection(database, {
    host: "localhost",
    port: 5432,
    database: "shop",
    user: "postgres",
    sslMode: "prefer",
    sslRootCert: null,
    readOnly: false,
  })
}

const undo = "ROLLBACK TO SAVEPOINT postuisql_explain; RELEASE SAVEPOINT postuisql_explain"

describe("what is sent", () => {
  test("a plan without ANALYZE needs no transaction", async () => {
    const connection = connect()
    const read = await readPlan(connection, "delete from orders", { analyze: false })
    assert.deepEqual(connection.statements, [planned])
    assert.equal(read.text, text)
    assert.equal(read.plans[0]?.root.type, "Hash Join")
  })

  test("ANALYZE runs in a transaction that is rolled back", async () => {
    const connection = connect()
    const read = await readPlan(connection, "delete from orders", { analyze: true })
    assert.deepEqual(connection.statements, ["BEGIN", measured, "ROLLBACK"])
    assert.equal(connection.transactionState, "idle")
    assert.equal(read.plans.length, 1)
  })

  test("a request made meanwhile waits for the end of that transaction", async () => {
    const connection = connect()
    const reading = readPlan(connection, "delete from orders", { analyze: true })
    const other = connection.query("select 1")
    await Promise.all([reading, other])
    assert.deepEqual(connection.statements, ["BEGIN", measured, "ROLLBACK", "select 1"])
  })

  test("in a transaction of the user, ANALYZE goes back to a savepoint", async () => {
    const connection = connect()
    await connection.query("begin")
    await readPlan(connection, "delete from orders", { analyze: true })
    assert.deepEqual(connection.statements, [
      "begin",
      "SAVEPOINT postuisql_explain",
      measured,
      undo,
    ])
  })
})

describe("what goes wrong", () => {
  const failure = new PgError({ severity: "ERROR", code: "22012", message: "division by zero" })

  test("the error of the statement comes back, and it is undone", async () => {
    const connection = connect()
    connection.database.failOn(measured, failure)
    await assert.rejects(readPlan(connection, "delete from orders", { analyze: true }), failure)
    assert.equal(connection.statements.at(-1), "ROLLBACK")
  })

  test("in a transaction of the user too", async () => {
    const connection = connect()
    connection.database.failOn(measured, failure)
    await connection.query("begin")
    await assert.rejects(readPlan(connection, "delete from orders", { analyze: true }), failure)
    assert.equal(connection.statements.at(-1), undo)
  })

  test("a cancelled statement is undone", async () => {
    const connection = connect()
    const controller = new AbortController()
    connection.pause()
    const { signal } = controller
    const reading = readPlan(connection, "delete from orders", { analyze: true, signal })
    controller.abort()
    connection.resume()
    await assert.rejects(reading, isCancelled)
    assert.equal(connection.transactionState, "idle")
  })

  test("nothing is sent for what cannot be explained", async () => {
    const connection = connect()
    for (const sql of ["", "select 1; select 2", "explain select 1"]) {
      await assert.rejects(readPlan(connection, sql, { analyze: true }), RefusedError)
    }
    assert.deepEqual(connection.statements, [])
  })

  test("an answer that is not a plan says so", async () => {
    for (const answer of [null, "Seq Scan"]) {
      const reading = readPlan(connect(answer), "delete from orders", { analyze: false })
      await assert.rejects(reading, PlanFormatError)
    }
  })
})

test("an error of the server is placed in the statement, whatever was sent before it", async () => {
  const wrong = "delete from orders"
  for (const analyze of [false, true]) {
    const sent = analyze ? measured : planned
    const places: [sent: number, given: number | null][] = [
      [sent.length - wrong.length + 13, 13],
      [2, null],
    ]
    for (const [position, given] of places) {
      const connection = connect()
      const fields = { severity: "ERROR", code: "42P01", message: "no such table", hint: "Look." }
      connection.database.failOn(sent, new PgError({ ...fields, position }))
      const expected = new PgError({ ...fields, position: given })
      await assert.rejects(readPlan(connection, wrong, { analyze }), expected)
    }
  }
})

test("the position of an error is given in the statement", () => {
  // The server counts the emoji as one character, and so must we.
  const sql = "select '🎉', nope"
  for (const analyze of [false, true]) {
    const options = analyze ? "ANALYZE, BUFFERS, FORMAT JSON" : "FORMAT JSON"
    const before = `EXPLAIN (${options}) `.length
    assert.equal(positionInStatement(sql, before + 1, analyze), 1)
    assert.equal(positionInStatement(sql, before + 13, analyze), 13)
    assert.equal(positionInStatement(sql, before, analyze), null)
  }
})
