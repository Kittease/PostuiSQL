// Counts linked rows on a real server. `test/connection-native.int.test.ts` compiles this file and
// runs it again as a native executable.

import assert from "node:assert/strict"
import { test } from "node:test"
import { connectionsTo, errorOf } from "../../test/helpers/connection.ts"
import { createTestDatabase } from "../../test/helpers/db.ts"
import { isCancelled } from "../core/errors.ts"
import { createCatalogService } from "../engines/postgresql/catalog.ts"
import { linkedRowsSql, linksTo } from "../engines/postgresql/linked-rows.ts"
import { countRowsOf } from "./linked-rows.ts"

const db = createTestDatabase()
const { targetWith, withConnection } = connectionsTo(db)
const timeoutMs = 60_000

test("the rows that reference a composite key are counted", async () => {
  await withConnection(targetWith(), async (connection) => {
    const catalog = await createCatalogService().snapshot(connection)
    const sql = "SELECT order_id, line_number FROM order_line_returns ORDER BY id LIMIT 1"
    const [row = []] = (await connection.execute(sql, [])).rows
    const lines = "SELECT * FROM order_lines"
    const { fields } = await connection.execute(`${lines} LIMIT 0`, [])
    const [link] = linksTo({ fields, sql: lines, catalog }, 0)?.links ?? []
    assert.ok(link !== undefined)
    const { signal } = new AbortController()
    const linked = linkedRowsSql(link, row)
    assert.equal(await countRowsOf(connection, linked, { signal, timeoutMs }), 1)
    assert.equal(connection.transactionState, "idle")
  })
})

test("a count that fails or takes too long gives nothing, and one that is cancelled rejects", async () => {
  await withConnection(targetWith(), async (connection) => {
    const controller = new AbortController()
    const { signal } = controller
    const slow = "SELECT 1 WHERE pg_sleep(120) IS NULL"
    assert.equal(
      await countRowsOf(connection, "SELECT 1 FROM missing", { signal, timeoutMs }),
      null,
    )
    assert.equal(await countRowsOf(connection, slow, { signal, timeoutMs: 50 }), null)
    const cancelled = countRowsOf(connection, slow, { signal, timeoutMs })
    setTimeout(() => controller.abort(), 50)
    assert.ok(isCancelled(await errorOf(cancelled)))
    const other = new AbortController()
    const options = { signal: other.signal, timeoutMs }
    assert.equal(await countRowsOf(connection, "SELECT 1", options), 1)
    assert.equal(connection.transactionState, "idle")
  })
})
