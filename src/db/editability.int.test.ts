// Checks what the server says about the columns of real queries, and that an edit found this way
// changes the right row. `test/connection-native.int.test.ts` compiles this file and runs it again
// as a native executable.
import assert from "node:assert/strict"
import { test } from "node:test"
import { connectionsTo, readValue, same } from "../../test/helpers/connection.ts"
import { createTestDatabase } from "../../test/helpers/db.ts"
import type { Change } from "../core/change.ts"
import type { Connection } from "../core/connection.ts"
import type { ResultSet } from "../core/result.ts"
import { createCatalogService } from "../engines/postgresql/catalog.ts"
import { buildChangeSet } from "../engines/postgresql/changes.ts"
import { analyzeEditability } from "../engines/postgresql/editability.ts"
import { type Editability, keyOfRow } from "./editability.ts"

const db = createTestDatabase()
const { targetWith, withConnection } = connectionsTo(db)
const services = createCatalogService()

interface Analysis {
  readonly result: ResultSet
  readonly editability: Editability
}

async function analyze(connection: Connection, sql: string): Promise<Analysis> {
  const result = await connection.execute(sql, [])
  const catalog = await services.snapshot(connection)
  return { result, editability: analyzeEditability(result.fields, sql, catalog) }
}

/** One text for each column, `=` and its name in its table or why it is locked, then the rows. */
function outcomes({ columns, rows }: Editability): string[] {
  return [
    ...columns.map((column) => (column.kind === "locked" ? column.reason : `=${column.column}`)),
    rows.kind === "locked" ? rows.reason : `rows of ${rows.relation.schema}.${rows.relation.name}`,
  ]
}

const computed = "The query computes this value: it is not a column of a table"
const noTable = "No column of the result comes from a table"
const repeatedOrders = "orders is in the query more than once, so the row to change is uncertain"

/** Each query, and its outcomes. */
const cases: readonly (readonly [string, readonly string[]])[] = [
  [
    "SELECT * FROM orders",
    [
      ..."=id =customer_id =status =total =currency =details =shipped_at".split(" "),
      ..."=created_at =updated_at".split(" "),
      "rows of public.orders",
    ],
  ],
  [
    "SELECT o.id, o.status, c.name FROM orders o JOIN customers c ON c.id = o.customer_id",
    [
      "=id",
      "=status",
      "customers.id is not in the result",
      "The rows come from several tables: orders and customers",
    ],
  ],
  ["SELECT count(*), sum(total) AS id FROM orders", [computed, computed, noTable]],
  [
    "SELECT id, total * 2, status::text, upper(currency) FROM orders",
    ["=id", computed, computed, computed, "rows of public.orders"],
  ],
  [
    "SELECT status, count(*) FROM orders GROUP BY status",
    ["orders.id is not in the result", computed, "orders.id is not in the result"],
  ],
  // The server names the view, not the tables under it.
  ["SELECT month FROM v_monthly_revenue", Array(2).fill("v_monthly_revenue is a view")],
  [
    "SELECT product_id FROM mv_product_sales",
    Array(2).fill("mv_product_sales is a materialized view"),
  ],
  ["SELECT email FROM newsletter_signups", Array(2).fill("newsletter_signups has no primary key")],
  [
    "SELECT * FROM audit.events LIMIT 1",
    [
      "audit.events.id is always numbered by the server",
      ..."=happened_at =actor =action =entity_id =payload".split(" "),
      "rows of audit.events",
    ],
  ],
  [
    "SELECT id, price, price_with_tax FROM products",
    [
      "=id",
      "=price",
      "products.price_with_tax is generated from other columns",
      "rows of public.products",
    ],
  ],
  [
    "SELECT order_id, quantity FROM order_lines",
    Array(3).fill("order_lines.line_number is not in the result"),
  ],
  [
    'SELECT "with ""quotes""" AS id, "Id" AS x FROM "Odd Names"',
    ['=with "quotes"', "=Id", "rows of public.Odd Names"],
  ],
  // The server looks for the source through queries, but not through UNION nor functions.
  [
    "WITH q AS (SELECT * FROM orders) SELECT n, s FROM (SELECT id AS n, status AS s FROM q) AS r",
    ["=id", "=status", "rows of public.orders"],
  ],
  ["SELECT id FROM orders UNION SELECT id FROM customers", [computed, noTable]],
  ["SELECT * FROM generate_series(1, 2) AS id", [computed, noTable]],
  [
    "SELECT ctid, id FROM orders LIMIT 1",
    ["This is a system column of orders", "=id", "rows of public.orders"],
  ],
  [
    "SELECT oid, relname FROM pg_class LIMIT 1",
    Array(3).fill("pg_class belongs to PostgreSQL itself"),
  ],
  // The server gives both aliases the same source.
  [
    "SELECT a.id, b.status FROM orders a JOIN orders b ON b.id = a.id + 1 LIMIT 1",
    Array(3).fill(repeatedOrders),
  ],
  [
    "WITH q AS (SELECT * FROM orders) SELECT a.id, b.status FROM q a JOIN q b USING (id) LIMIT 1",
    Array(3).fill(repeatedOrders),
  ],
  [
    "UPDATE orders SET total = 1 WHERE id = 1 RETURNING id, total",
    ["=id", "=total", "rows of public.orders"],
  ],
]

for (const [sql, expected] of cases) {
  test(sql, async () => {
    await withConnection(targetWith(), async (connection) => {
      const { editability } = await analyze(connection, sql)
      same(outcomes(editability), [...expected])
    })
  })
}

test("a table created after the catalog was read is locked until it is refreshed", async () => {
  await withConnection(targetWith(), async (connection) => {
    await services.snapshot(connection)
    await connection.query("CREATE TABLE late (id integer PRIMARY KEY)")
    const before = await analyze(connection, "SELECT * FROM late")
    const reason = "Its table is not in the schema that was read: refresh the schema"
    same(outcomes(before.editability), [reason, reason])
    await services.refresh(connection)
    const after = await analyze(connection, "SELECT * FROM late")
    same(outcomes(after.editability), ["=id", "rows of public.late"])
  })
})

test("in a join, an edit changes the row of its own table", async () => {
  await withConnection(targetWith(), async (connection) => {
    const { result, editability } = await analyze(
      connection,
      `SELECT c.name AS customer, o.id AS "order", c.id AS id
       FROM orders o JOIN customers c ON c.id = o.customer_id WHERE o.id = 5`,
    )
    const [target] = editability.columns
    const [row] = result.rows
    assert.ok(target?.kind === "editable" && row !== undefined)
    // Customer 86 placed the order 5.
    const key = keyOfRow(target.key, row)
    assert.ok(key !== null)
    same(key, [{ column: "id", value: "86" }])

    const { relation, column } = target
    const to = { kind: "value", value: "New name" } as const
    const edits = [{ column, from: row[0] ?? null, to }]
    const change: Change = { kind: "update", id: "1", relation, key, edits }
    const { relations, foreignKeys } = await services.snapshot(connection)
    const { statements } = buildChangeSet([change], { relations, foreignKeys })
    const [statement] = statements
    assert.ok(statement !== undefined)
    const { rowCount } = await connection.execute(statement.sql, statement.params)
    assert.equal(rowCount, 1)
    const changed = "SELECT string_agg(id::text, ',') FROM customers WHERE name = 'New name'"
    assert.equal(await readValue(connection, changed), "86")
  })
})

test("a row that an outer join did not find has no key", async () => {
  await withConnection(targetWith(), async (connection) => {
    const { result, editability } = await analyze(
      connection,
      `SELECT p.id, r.id, r.reason FROM order_lines l
         JOIN products p ON p.id = l.product_id
         LEFT JOIN order_line_returns r USING (order_id, line_number)
       WHERE l.order_id IN (10, 11) AND l.line_number = 1 ORDER BY l.order_id`,
    )
    const reason = editability.columns[2]
    assert.ok(reason?.kind === "editable")
    same(
      result.rows.map((row) => keyOfRow(reason.key, row) !== null),
      [true, false],
    )
  })
})
