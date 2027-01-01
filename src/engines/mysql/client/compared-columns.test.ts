// Which column each parameter of a statement is about.
import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { mariadbDialect } from "../../mariadb/dialect.ts"
import { readComparedColumns } from "./compared-columns.ts"

const cases: [sql: string, tables: string, columns: (string | null)[]][] = [
  ["DELETE FROM orders WHERE id = ?", "orders", ["id"]],
  ["UPDATE orders SET total = ?, name=? WHERE ? = id", "orders", ["total", "name", "id"]],
  ["UPDATE LOW_PRIORITY IGNORE a SET b = ?", "a", ["b"]],
  ["update `my shop`.`a b` x set x.`c``d` = ?", "`my shop`.`a b` x", ["x.`c``d`"]],
  [
    "SELECT * FROM a JOIN b USING (id) WHERE b.n <=> ? LIMIT ?",
    "a JOIN b USING (id)",
    ["b.n", null],
  ],
  ["DELETE FROM a USING a JOIN b USING (id) WHERE a.n = ?", "a JOIN b USING (id)", ["a.n"]],
  ["DELETE a FROM a JOIN b ON a.id = b.id WHERE b.n > ?", "a JOIN b ON a.id = b.id", ["b.n"]],
  ["SELECT 1 FROM a WHERE n IN (?, 2, ?) AND m NOT IN (?)", "a", ["n", "n", "m"]],
  ["SELECT 1 FROM a WHERE n BETWEEN ? AND ? OR m NOT BETWEEN ? AND ?", "a", ["n", "n", "m", "m"]],
  ["DELETE FROM a WHERE (n = ?) /* ? */ AND s = '?'", "a", ["n"]],
  ["DELETE FROM a WHERE date = ?", "a", ["date"]],
  // What is compared is more than a column.
  ["SELECT 1 FROM a WHERE n + 1 = ? AND f(n) = ? AND ? = n + 1", "a", [null, null, null]],
  ["SELECT 1 FROM a WHERE n IN (1 + ?) AND ? = f(n)", "a", ["n", null]],
  ["INSERT INTO a SELECT 1", "", []],
  // The names of a query inside are those of its own tables.
  ["DELETE FROM a WHERE id IN (SELECT id FROM b WHERE n = ?) AND m = ?", "a", [null, "m"]],
  ["SELECT (SELECT 1 FROM b), c FROM a WHERE n = ?", "a", ["n"]],
]

describe("the columns of the parameters of", () => {
  for (const [sql, tables, columns] of cases) {
    test(sql, () => {
      const found = readComparedColumns(sql, mariadbDialect)
      assert.deepEqual(found, tables === "" ? null : { tables, columns })
    })
  }
})

test("the tables are not guessed", () => {
  const statements = [
    "SELECT ?",
    "SELECT 1 FROM a WHERE n = ? UNION SELECT 1 FROM b WHERE n = ?",
    "WITH a AS (SELECT 1 AS n) SELECT * FROM a WHERE n = ?",
    "SELECT 1 FROM /*!50000 b, */ a WHERE n = ?",
    "CALL p(?)",
    "UPDATE",
    "",
  ]
  for (const sql of statements) {
    assert.equal(readComparedColumns(sql, mariadbDialect), null, sql)
  }
})
