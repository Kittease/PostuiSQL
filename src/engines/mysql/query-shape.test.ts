import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { mariadbDialect } from "../mariadb/dialect.ts"
import { mysqlDialect } from "./dialect.ts"
import { readShape } from "./query-shape.ts"

describe("the shape of a query", () => {
  test("is that of one table when it only reads plain columns of it", () => {
    for (const dialect of [mysqlDialect, mariadbDialect]) {
      const shape = readShape(
        "SELECT o.id, `a b` FROM shop.orders AS o WHERE o.id IN (SELECT 1 LIMIT 1) ORDER BY total DESC, o.id",
        dialect,
      )
      assert.deepEqual(shape?.tableQuery, {
        columns: "o.id, `a b`",
        table: "shop.orders",
        source: "shop.orders AS o",
        qualifier: "o",
        filter: "WHERE o.id IN (SELECT 1 LIMIT 1)",
        sort: [
          { name: "total", descending: true },
          { name: "o.id", descending: false },
        ],
      })
      assert.equal(shape.isLimited, false)
      assert.equal(shape.isSorted, true)
    }
  })

  test("names the table as its columns can", () => {
    const qualifiers = [
      "SELECT * FROM orders",
      "SELECT * FROM shop.orders",
      "SELECT * FROM `shop`.`odd name`",
      "SELECT * FROM orders o",
      "(SELECT * FROM orders)",
    ].map((sql) => readShape(sql, mysqlDialect)?.tableQuery?.qualifier)
    assert.deepEqual(qualifiers, ["orders", "orders", "`odd name`", "o", "orders"])
  })

  test("is not that of one table when the rows could be others", () => {
    for (const sql of [
      "SELECT DISTINCT name FROM orders",
      "SELECT id AS total FROM orders",
      "SELECT count(*) FROM orders",
      "SELECT * FROM orders, customers",
      "SELECT * FROM orders JOIN customers",
      "SELECT * FROM (SELECT 1) AS a",
      "SELECT * FROM orders GROUP BY id",
      "SELECT * FROM orders WHERE id = 1 GROUP BY id",
      "SELECT * FROM orders ORDER BY total + 1",
      "SELECT * FROM orders LIMIT 5",
      "SELECT * FROM orders USE INDEX (a)",
      "SELECT a FROM b UNION SELECT c FROM d",
      "WITH a AS (SELECT 1) SELECT * FROM a",
      "SELECT 1",
    ]) {
      const shape = readShape(sql, mysqlDialect)
      assert.ok(shape !== null, sql)
      assert.equal(shape.tableQuery, null, sql)
    }
  })

  test("says when the query has its own limit", () => {
    for (const [sql, isLimited] of [
      ["SELECT * FROM a LIMIT 5", true],
      ["(SELECT * FROM a LIMIT 5)", true],
      ["SELECT 1 UNION SELECT 2 LIMIT 1", true],
      ["SELECT * FROM a OFFSET 5 ROWS", true],
      ["SELECT * FROM a FETCH FIRST 5 ROWS ONLY", true],
      ["SELECT * FROM (SELECT 1 LIMIT 5) AS a", false],
      ["SELECT 'limit' -- limit", false],
    ] as [string, boolean][]) {
      assert.equal(readShape(sql, mariadbDialect)?.isLimited, isLimited, sql)
    }
  })

  test("leaves alone what follows a query in parentheses", () => {
    assert.equal(readShape("(SELECT * FROM a LIMIT 5) ORDER BY b", mysqlDialect), null)
    assert.ok(readShape("(SELECT 1) UNION (SELECT 2)", mysqlDialect) !== null)
  })
})
