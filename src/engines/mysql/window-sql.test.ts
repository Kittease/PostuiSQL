import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { mysqlDialect } from "./dialect.ts"
import { readShape } from "./query-shape.ts"
import { WindowSql } from "./window-sql.ts"

function sqlFor(sql: string, key: readonly string[] = [], version = 80_400): WindowSql {
  const shape = readShape(sql, mysqlDialect)
  assert.ok(shape !== null)
  return new WindowSql(shape, key, mysqlDialect, version)
}

describe("the windows of a query", () => {
  test("of one table are in the order of its key, whose rows are found first", () => {
    const sql = sqlFor("SELECT * FROM shop.orders", ["id"])
    assert.equal(sql.isOrdered, true)
    assert.equal(
      sql.window("limited", 0, 200, null),
      "SELECT * FROM shop.orders\nORDER BY orders.id\nLIMIT 200 OFFSET 0",
    )
    assert.equal(
      sql.window("keys", 400, 200, 5),
      `SELECT orders.* FROM (
SELECT orders.id AS postuisql_k1 FROM shop.orders ORDER BY orders.id LIMIT 200 OFFSET 400
) AS postuisql_rows STRAIGHT_JOIN shop.orders ON orders.id = postuisql_rows.postuisql_k1
ORDER BY orders.id`,
    )
  })

  test("have the key after the sort, in the same direction and only once", () => {
    const text = (sql: string) => sqlFor(sql, ["a", "b"]).text.split("ORDER BY ")[1]
    assert.equal(text("SELECT * FROM t ORDER BY c DESC"), "c DESC, t.a DESC, t.b DESC")
    assert.equal(text("SELECT * FROM t AS u ORDER BY u.`B`, c"), "u.`B`, c, u.a")
  })

  test("keep the order of the server when there are only conditions, or no key", () => {
    for (const [sql, key] of [
      ["SELECT * FROM t WHERE a = 1", ["id"]],
      ["SELECT * FROM t", []],
    ] as [string, string[]][]) {
      const statements = sqlFor(sql, key)
      assert.equal(statements.isOrdered, false)
      assert.equal(statements.text, sql)
    }
  })

  test("go around a query that has a limit, which one after it would replace", () => {
    const sql = sqlFor("SELECT a FROM t LIMIT 9")
    assert.equal(sql.firstForm, "inside")
    assert.equal(
      sql.window("inside", 5, 5, null),
      "SELECT * FROM (\nSELECT a FROM t LIMIT 9\n) AS postuisql_rows LIMIT 5 OFFSET 5",
    )
  })

  test("are taken among all the sorted rows when the server sorts them", () => {
    const sql = sqlFor("SELECT a, count(*) FROM t GROUP BY a ORDER BY 2")
    const sorted = "SELECT a, count(*) FROM t GROUP BY a ORDER BY 2\nLIMIT 18446744073709551615"
    assert.equal(
      sql.window("sorted", 5, 5, 2),
      `WITH postuisql_rows (postuisql_c1, postuisql_c2) AS (\n${sorted}\n) SELECT * FROM postuisql_rows LIMIT 5 OFFSET 5`,
    )
    assert.equal(sql.whole("sorted"), sorted)
  })

  test("do without names for the columns on a server that has no WITH", () => {
    assert.equal(
      sqlFor("SELECT 1", [], 50_744).count(1),
      "SELECT count(*) FROM (\nSELECT 1\n) AS postuisql_rows",
    )
  })
})
