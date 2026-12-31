// Looks for referenced rows on a real server. `test/connection-native.int.test.ts` compiles this
// file and runs it again as a native executable.
import assert from "node:assert/strict"
import { test } from "node:test"
import { connectionsTo, errorOf, readValue } from "../../test/helpers/connection.ts"
import { createTestDatabase } from "../../test/helpers/db.ts"
import type { Connection } from "../core/connection.ts"
import { isCancelled, RefusedError } from "../core/errors.ts"
import { createCatalogService } from "../engines/postgresql/catalog.ts"
import { findReferencedRows } from "../engines/postgresql/referenced-rows.ts"
import { maxReferencedRows, type Reference, referenceOf } from "./referenced-rows.ts"

const db = createTestDatabase()
db.psql(`
  CREATE DOMAIN place AS varchar(80);
  CREATE TABLE "Odd ""Refs""" ("Key %" text PRIMARY KEY, code char(4), "the place" place);
  INSERT INTO "Odd ""Refs""" VALUES
    ('a_1', 'x', '100% cotton'), ('ab1', 'y', E'back\\\\slash'), ('c', 'z', NULL);
  CREATE TABLE visits (id int PRIMARY KEY, ref text REFERENCES "Odd ""Refs""")`)
const { targetWith, withConnection } = connectionsTo(db)

async function referenceFrom(
  connection: Connection,
  name: string,
  column: string,
): Promise<Reference> {
  const snapshot = await createCatalogService().snapshot(connection)
  const found = referenceOf({ schema: "public", name }, column, snapshot, connection.types)
  assert.ok(found !== null)
  return found
}

test("customers are found by a part of their name, and by the start of their key", async () => {
  await withConnection(targetWith(), async (connection) => {
    const reference = await referenceFrom(connection, "orders", "customer_id")
    // The address comes first in the table, but its type is a domain.
    assert.equal(reference.label, "name")
    const named = await findReferencedRows(connection, reference, "lOVel")
    assert.equal(named.length, maxReferencedRows)
    for (const { label } of named) {
      assert.match(label ?? "", /Lovelace$/)
    }
    const numbered = await findReferencedRows(connection, reference, "199")
    const keys = numbered.map(({ key }) => key)
    assert.equal(keys.join(), "199,1990,1991,1992,1993,1994,1995,1996,1997,1998,1999")
    const first = await findReferencedRows(connection, reference, "")
    assert.equal(first[0]?.key, "1")
    assert.equal(first[9]?.key, "10")
    assert.equal(connection.transactionState, "idle")
  })
})

test("a key of several columns gives each value once", async () => {
  await withConnection(targetWith(), async (connection) => {
    const reference = await referenceFrom(connection, "order_line_returns", "line_number")
    assert.equal(reference.relation.name, "order_lines")
    const keys = (await findReferencedRows(connection, reference, "")).map(({ key }) => key)
    assert.ok(keys.length > 0)
    assert.equal(new Set(keys).size, keys.length)
  })
})

test("names are quoted, and what is typed is never a pattern", async () => {
  await withConnection(targetWith(), async (connection) => {
    const reference = await referenceFrom(connection, "visits", "ref")
    assert.equal(reference.label, "code")
    const byPlace: Reference = {
      relation: reference.relation,
      key: reference.key,
      label: "the place",
    }
    const find = async (text: string) => {
      const rows = await findReferencedRows(connection, byPlace, text)
      return rows.map(({ key }) => key).join()
    }
    assert.equal(await find("a_"), "a_1")
    assert.equal(await find("0% c"), "a_1")
    assert.equal(await find("k\\s"), "ab1")
    assert.equal(await find("%"), "a_1")
    assert.equal(await find("'"), "")
    assert.equal(await find("C"), "c,a_1,ab1")
  })
})

test("a search that waits is cancelled, and the connection stays usable", async () => {
  await withConnection(targetWith(), async (blocker) => {
    await withConnection(targetWith(), async (connection) => {
      const reference = await referenceFrom(connection, "orders", "customer_id")
      await blocker.query("BEGIN; LOCK TABLE public.customers IN ACCESS EXCLUSIVE MODE")
      const controller = new AbortController()
      const found = errorOf(
        findReferencedRows(connection, reference, "ada", { signal: controller.signal }),
      )
      setTimeout(() => controller.abort(), 100)
      assert.ok(isCancelled(await found))
      const late = await errorOf(
        findReferencedRows(connection, reference, "ada", { timeoutMs: 100 }),
      )
      assert.ok(isCancelled(late))
      assert.equal(await readValue(connection, "SELECT 1"), "1")
      assert.equal(connection.transactionState, "idle")
      await blocker.query("ROLLBACK")
    })
  })
})

test("a transaction of the user is left as it is", async () => {
  await withConnection(targetWith(), async (connection) => {
    const reference = await referenceFrom(connection, "orders", "customer_id")
    await connection.query("BEGIN")
    const error = await errorOf(findReferencedRows(connection, reference, "ada"))
    assert.ok(error instanceof RefusedError)
    assert.equal(connection.transactionState, "in-transaction")
    await connection.query("ROLLBACK")
  })
})
