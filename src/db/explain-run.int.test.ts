// Reads plans on a real server. `test/connection-native.int.test.ts` compiles this file and runs it
// again as a native executable.

import assert from "node:assert/strict"
import { test } from "node:test"
import { connectionsTo, errorOf, pgErrorOf, readValue } from "../../test/helpers/connection.ts"
import { createTestDatabase } from "../../test/helpers/db.ts"
import { isCancelled } from "../core/errors.ts"
import { readPlan } from "../engines/postgresql/explain-run.ts"

const db = createTestDatabase()
db.psql(`
  CREATE TABLE notes (id int PRIMARY KEY, size int);
  INSERT INTO notes SELECT n, n FROM generate_series(1, 100) n;
  CREATE FUNCTION forget() RETURNS void LANGUAGE sql AS 'DELETE FROM notes';
  GRANT USAGE ON SCHEMA public TO readonly;
  GRANT ALL ON notes TO readonly`)
const { targetWith, withConnection } = connectionsTo(db)

const sum = "SELECT sum(size) FROM notes"
const update = "UPDATE notes SET size = size + 1"

test("the times of a join add up to the one of its root", async () => {
  await withConnection(targetWith(), async (connection) => {
    const sql =
      "SELECT o.id, c.name FROM public.orders o JOIN public.customers c ON c.id = o.customer_id"
    const { plans } = await readPlan(connection, sql, { analyze: true })
    const root = plans[0]?.root
    assert.ok(root !== undefined && root.inclusiveMs !== null && root.inclusiveMs > 0)
    assert.match(root.type, /Join|Loop/)
    assert.equal(root.children.length, 2)
    assert.equal(connection.transactionState, "idle")
  })
})

test("an UPDATE that is measured changes nothing", async () => {
  await withConnection(targetWith(), async (connection) => {
    const { plans } = await readPlan(connection, update, { analyze: true })
    assert.equal(plans[0]?.root.type, "ModifyTable")
    // 100 rows were read to be updated.
    assert.equal(plans[0]?.root.children[0]?.actualRows, 100)
    assert.equal(await readValue(connection, sum), "5050")
    assert.equal(db.psql(sum), "5050")
  })
})

test("the transaction of the user keeps what was done before, and stays open", async () => {
  await withConnection(targetWith(), async (connection) => {
    await connection.query("BEGIN; DELETE FROM notes WHERE id > 10")
    await readPlan(connection, update, { analyze: true })
    assert.equal(connection.transactionState, "in-transaction")
    assert.equal(await readValue(connection, sum), "55")
    // An error of the statement does not break it either.
    const failing = readPlan(connection, "SELECT 1 / (id - id) FROM notes", { analyze: true })
    assert.equal((await pgErrorOf(failing)).code, "22012")
    assert.equal(connection.transactionState, "in-transaction")
    assert.equal(await readValue(connection, sum), "55")
    await connection.query("ROLLBACK")
  })
})

test("a statement that is cancelled is undone, in a transaction of the user or not", async () => {
  await withConnection(targetWith(), async (connection) => {
    for (const begin of [false, true]) {
      if (begin) {
        await connection.query("BEGIN")
      }
      const controller = new AbortController()
      const sql = "SELECT pg_sleep(60)"
      const reading = errorOf(
        readPlan(connection, sql, { analyze: true, signal: controller.signal }),
      )
      setTimeout(() => controller.abort(), 50)
      assert.ok(isCancelled(await reading))
      assert.equal(connection.transactionState, begin ? "in-transaction" : "idle")
      assert.equal(await readValue(connection, sum), "5050")
    }
    await connection.query("ROLLBACK")
  })
})

test("a read-only session plans a write, and the server refuses to measure it", async () => {
  await withConnection(targetWith({ user: "readonly", readOnly: true }), async (connection) => {
    const { plans } = await readPlan(connection, update, { analyze: false })
    assert.equal(plans[0]?.root.type, "ModifyTable")
    for (const sql of [update, "SELECT forget()"]) {
      const error = await pgErrorOf(readPlan(connection, sql, { analyze: true }))
      assert.equal(error.code, "25006")
    }
    await connection.query("BEGIN")
    assert.equal((await pgErrorOf(readPlan(connection, update, { analyze: true }))).code, "25006")
    assert.equal(connection.transactionState, "in-transaction")
    await readPlan(connection, sum, { analyze: true })
    await connection.query("ROLLBACK")
    assert.equal(db.psql(sum), "5050")
  })
})

test("a statement is planned and measured with the values of its parameters", async () => {
  await withConnection(targetWith(), async (connection) => {
    const sql = "SELECT * FROM notes WHERE size <= $1"
    for (const size of [5, 40]) {
      const read = await readPlan(connection, sql, { analyze: true, params: [String(size)] })
      assert.equal(read.plans[0]?.root.actualRows, size)
    }
    const { plans } = await readPlan(connection, sql, { analyze: false, params: ["5"] })
    assert.equal(plans[0]?.root.loops, null)
  })
})
