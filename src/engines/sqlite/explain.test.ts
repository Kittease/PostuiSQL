// The plans of a real SQLite file. `test/engines/sqlite/native.test.ts` compiles this file and runs it
// again as a native executable, with the SQLite that the app has inside.
import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { errorOf } from "../../../test/helpers/connection.ts"
import { openFile, pause, same, slowQuery, withFile } from "../../../test/helpers/sqlite.ts"
import "../../../test/helpers/whole-runtime.ts"
import { isCancelled, RefusedError, ServerError } from "../../core/errors.ts"
import type { PlanNode, QueryPlan } from "../../core/plan.ts"
import type { Value } from "../../core/result.ts"
import type { SqliteConnection } from "./connection.ts"
import { readPlan } from "./explain.ts"

const tables = `
  CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT COLLATE NOCASE, city TEXT);
  CREATE INDEX customers_name ON customers (name);
  CREATE TABLE orders (id INTEGER PRIMARY KEY, customer_id INT, total REAL);
  CREATE INDEX orders_customer ON orders (customer_id);
  INSERT INTO customers VALUES (1, 'Ada', 'Paris'), (2, 'Grace', 'Lyon');
  INSERT INTO orders VALUES (1, 1, 10), (2, 2, 20);
`

async function planOf(
  connection: SqliteConnection,
  sql: string,
  params: readonly Value[] = [],
): Promise<QueryPlan> {
  const { plans } = await readPlan(connection, sql, { analyze: false, params })
  const plan = plans.at(0)
  assert.ok(plan !== undefined && plans.length === 1, sql)
  return plan
}

/** Every node from top to bottom. */
function nodesOf(node: PlanNode): readonly PlanNode[] {
  return [node, ...node.children.flatMap(nodesOf)]
}

/** The labels of a plan, each behind two spaces for each node above it. */
function outline({ label, children }: PlanNode, depth = 0): string {
  const below = children.map((child) => `\n${outline(child, depth + 1)}`)
  return `${"  ".repeat(depth)}${label}${below.join("")}`
}

async function refusal(connection: SqliteConnection, sql: string, analyze = false) {
  const error = await errorOf(readPlan(connection, sql, { analyze }))
  assert.ok(error instanceof RefusedError, `${sql}: ${String(error)}`)
  return error.message
}

describe("a plan", () => {
  test("has the steps of SQLite as a tree, in their order", async () => {
    await withFile(tables, async (connection) => {
      const { root } = await planOf(
        connection,
        "SELECT o.id FROM orders o WHERE o.customer_id IN (SELECT id FROM customers WHERE city = 'x') ORDER BY o.total",
      )
      assert.equal(
        outline(root),
        [
          "QUERY PLAN",
          "  SEARCH o USING INDEX orders_customer (customer_id=?)",
          "  LIST SUBQUERY 1",
          "    SCAN customers",
          "  USE TEMP B-TREE FOR ORDER BY",
        ].join("\n"),
      )
      const nodes = nodesOf(root)
      same(
        nodes.map(({ id }) => id),
        [0, 1, 2, 3, 4],
      )
      same(
        nodes.map(({ type }) => type),
        ["QUERY PLAN", "SEARCH", "LIST SUBQUERY 1", "SCAN", "USE TEMP B-TREE FOR ORDER BY"],
      )
    })
  })

  test("has no cost, no time and no count of rows, for any kind of statement", async () => {
    await withFile(tables, async (connection) => {
      for (const sql of [
        "SELECT 1",
        "SELECT * FROM orders JOIN customers c ON c.id = customer_id",
        "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n LIMIT 9) SELECT * FROM n",
        "UPDATE orders SET total = 0",
        "DELETE FROM orders WHERE customer_id = 1",
        "-- a comment\nINSERT INTO orders SELECT id + 10, id, 0 FROM customers;",
      ]) {
        const plan = await planOf(connection, sql)
        same([plan.planningMs, plan.executionMs, plan.details], [null, null, []], sql)
        for (const node of nodesOf(plan.root)) {
          assert.notEqual(node.label, "", sql)
          same([node.startupCost, node.totalCost, node.estimatedRows], [null, null, null], sql)
          same([node.actualRows, node.loops, node.misestimate], [null, null, null], sql)
          same([node.inclusiveMs, node.exclusiveMs, node.slowest], [null, null, false], sql)
        }
      }
      const { rows } = await connection.execute("SELECT count(*), sum(total) FROM orders", [])
      same(rows, [["2", "30.0"]])
    })
  })

  test("is copied as JSON, with every row that SQLite gave", async () => {
    await withFile(`CREATE TABLE "a ""b" (x)`, async (connection) => {
      const sql = `SELECT * FROM "a ""b" UNION ALL SELECT 1`
      const { text } = await readPlan(connection, sql, { analyze: false })
      const { rows } = await connection.execute(`EXPLAIN QUERY PLAN ${sql}`, [])
      const lines = text.split("\n")
      assert.equal(lines.length, rows.length + 2)
      assert.match(text, /"detail": "SCAN a \\"b"/)
      const read = JSON.parse(text) as { id: number; parent: number; detail: string }[]
      same(
        read.map(({ id, parent, detail }) => [String(id), String(parent), detail]),
        rows.map((row) => [row.at(0), row.at(1), row.at(3)]),
      )
    })
  })

  test("is the one for the values of the parameters", async () => {
    await withFile(tables, async (connection) => {
      const sql = "SELECT name FROM customers WHERE name LIKE ?1"
      const labels: string[] = []
      for (const value of ["ad%", "%da"]) {
        const { root } = await planOf(connection, sql, [value])
        labels.push(root.children.map(({ type }) => type).join())
      }
      same(labels, ["SEARCH", "SCAN"])
      const many = readPlan(connection, sql, { analyze: false, params: ["a", "b"] })
      assert.match(String(await errorOf(many)), /more values than parameters/)
    })
  })

  test("is given for a write on a read-only connection, which writes nothing", async () => {
    await withFile(tables, async (connection, file) => {
      await connection.query("SELECT 1")
      const reader = await openFile(file, true)
      try {
        const { root } = await planOf(reader, "UPDATE orders SET total = 0 WHERE id = 1")
        assert.match(outline(root), /SEARCH orders USING INTEGER PRIMARY KEY/)
      } finally {
        await reader.close()
      }
    })
  })
})

describe("what has no plan", () => {
  test("nothing is measured, and nothing runs", async () => {
    await withFile(tables, async (connection) => {
      for (const sql of ["SELECT * FROM orders", "DELETE FROM orders"]) {
        assert.equal(
          await refusal(connection, sql, true),
          "SQLite does not tell how long the steps of a statement take. Ask for its plan only.",
        )
      }
      same((await connection.execute("SELECT count(*) FROM orders", [])).rows, [["2"]])
    })
  })

  test("says why", async () => {
    await withFile(tables, async (connection) => {
      const cases: readonly (readonly [sql: string, message: RegExp])[] = [
        ["-- nothing", /^There is no statement to explain/],
        ["SELECT 1; DELETE FROM orders", /^Only one statement can be explained/],
        ["explain query plan SELECT 1", /^This statement is an EXPLAIN already/],
        ["/* no step */ INSERT INTO orders VALUES (9, 9, 9)", /^SQLite gives no plan for this/],
        // It empties the table without reading its rows.
        ["DELETE FROM orders", /^SQLite gives no plan for this/],
        ["CREATE TABLE other (a)", /^SQLite gives no plan for this/],
      ]
      for (const [sql, message] of cases) {
        assert.match(await refusal(connection, sql), message)
      }
      same((await connection.execute("SELECT count(*) FROM orders", [])).rows, [["2"]])
    })
  })

  test("a PRAGMA is refused, as SQLite would apply it", async () => {
    await withFile(tables, async (connection) => {
      const readKeys = async () => (await connection.execute("PRAGMA foreign_keys", [])).rows
      const before = await readKeys()
      for (const value of ["0", "1"]) {
        const sql = `/* quiet */ pragma foreign_keys = ${value}`
        assert.match(await refusal(connection, sql), /^A PRAGMA has no plan/)
        same(await readKeys(), before)
      }
    })
  })

  test("an error of SQLite is given as it is, and has no position", async () => {
    await withFile(tables, async (connection) => {
      const error = await errorOf(readPlan(connection, "SELECT nope", { analyze: false }))
      assert.ok(error instanceof ServerError, String(error))
      same([error.message, error.position], ["no such column: nope", null])
    })
  })
})

describe("the transaction of the user", () => {
  test("stays open, with what it changed", async () => {
    await withFile(tables, async (connection) => {
      await connection.query("BEGIN; UPDATE orders SET total = 5")
      await planOf(connection, "DELETE FROM orders WHERE total > 1")
      await errorOf(planOf(connection, "SELECT nope"))
      assert.equal(connection.transactionState, "in-transaction")
      same((await connection.execute("SELECT sum(total) FROM orders", [])).rows, [["10.0"]])
      await connection.query("ROLLBACK")
    })
  })

  test("stays open when the plan is cancelled while it is read", async () => {
    await withFile(tables, async (connection) => {
      await connection.query("BEGIN; UPDATE orders SET total = 5")
      const controller = new AbortController()
      const { signal } = controller
      const reading = errorOf(
        readPlan(connection, "SELECT * FROM orders", { analyze: false, signal }),
      )
      controller.abort()
      assert.ok(isCancelled(await reading))
      assert.ok(
        isCancelled(await errorOf(readPlan(connection, "SELECT 1", { analyze: false, signal }))),
      )
      same((await connection.execute("SELECT sum(total) FROM orders", [])).rows, [["10.0"]])
      same([connection.transactionState, connection.warnings], ["in-transaction", []])
      await connection.query("ROLLBACK")
    })
  })

  test("a plan that waits for a long statement is given up at once", async () => {
    await withFile(tables, async (connection) => {
      const slow = errorOf(connection.query(slowQuery))
      await pause(50)
      const controller = new AbortController()
      const { signal } = controller
      const reading = errorOf(readPlan(connection, "SELECT 1", { analyze: false, signal }))
      controller.abort()
      assert.ok(isCancelled(await reading))
      await connection.cancel()
      assert.ok(isCancelled(await slow))
    })
  })
})
