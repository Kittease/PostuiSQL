// Which names of a query stand for another query, and which query a filter is around.
import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { addCondition, addSort } from "../../../sql/rewrite.ts"
import { mariadbDialect } from "../../mariadb/dialect.ts"
import { mysqlDialect } from "../dialect.ts"
import { readSources } from "./sources.ts"

const cases: [sql: string, derived: string[], inner: string | null][] = [
  ["SELECT * FROM orders", [], null],
  ["SELECT max(id), (1 + 2) AS n FROM orders o WHERE id IN (1, 2)", [], null],
  ["SELECT * FROM (SELECT * FROM orders) AS q", ["q"], "SELECT * FROM orders"],
  [
    "select * from (select * from a limit 2) `My q` where id > 1 order by (id)",
    ["my q"],
    "select * from a limit 2",
  ],
  ["SELECT * FROM (\n-- all\nSELECT 1\n) q LIMIT 3 FOR UPDATE", ["q"], "\n-- all\nSELECT 1\n"],
  ["SELECT * FROM ((SELECT 1) UNION (SELECT 2)) AS q", ["q"], "(SELECT 1) UNION (SELECT 2)"],
  [
    "SELECT * FROM (WITH c AS (SELECT 1) SELECT * FROM c) AS q",
    ["c", "q"],
    "WITH c AS (SELECT 1) SELECT * FROM c",
  ],
  ["SELECT * FROM (TABLE orders) AS q", ["q"], "TABLE orders"],
  // Its columns are not those of the query inside, or not all of them.
  ["SELECT id FROM (SELECT * FROM a) AS q", ["q"], null],
  ["SELECT * FROM (SELECT * FROM a) AS q (x, y)", ["q"], null],
  ["SELECT * FROM (SELECT * FROM a) AS q, b", ["q"], null],
  ["SELECT * FROM (SELECT * FROM a) AS q JOIN b ON b.id = q.id", ["q"], null],
  ["SELECT * FROM (SELECT * FROM a) AS q GROUP BY id", ["q"], null],
  ["SELECT * FROM (SELECT * FROM a) AS q WHERE id = 1 UNION SELECT * FROM b", ["q"], null],
  // A filter can hold queries of its own.
  [
    "SELECT * FROM (SELECT * FROM a) AS q WHERE id IN (SELECT id FROM b UNION SELECT 1)",
    ["q"],
    "SELECT * FROM a",
  ],
  // The names of `WITH`, and the other names that they are given.
  ["WITH c AS (SELECT 1), `D` (x) AS (SELECT 2) SELECT * FROM c JOIN d y", ["c", "d", "y"], null],
  ["SELECT a.* FROM a JOIN (SELECT 1) AS b ON true", ["b"], null],
  ["SELECT a.* FROM a JOIN LATERAL (SELECT a.id) b ON true", ["b"], null],
  ["SELECT * FROM JSON_TABLE('[]', '$[*]' COLUMNS (id INT PATH '$')) AS orders", ["orders"], null],
  ["SELECT '(SELECT 1) AS q', `(select` FROM a -- (SELECT 1) AS z", [], null],
]

describe("the sources of", () => {
  for (const [sql, derived, inner] of cases) {
    test(sql.replaceAll("\n", " "), () => {
      for (const dialect of [mysqlDialect, mariadbDialect]) {
        const found = readSources(sql, dialect)
        assert.ok(found !== null)
        assert.deepEqual([...found.derived].sort(), derived)
        assert.equal(found.inner, inner)
      }
    })
  }
})

test("are not told when a part of the query may not run, or is not read", () => {
  for (const sql of [
    "SELECT * FROM (SELECT * FROM a) /*!99999 AS b */ q",
    "SELECT * FROM { OJ a LEFT OUTER JOIN a b ON a.id = b.n }",
  ]) {
    assert.equal(readSources(sql, mysqlDialect), null, sql)
  }
  assert.ok(readSources("SELECT /*!50000 id */ FROM a", mysqlDialect) !== null)
})

test("the query that our filters go around is found", () => {
  const whole = "SELECT id, name FROM people GROUP BY id"
  const filtered = addSort(
    addCondition(
      whole,
      { kind: "column", column: "id", operator: ">", values: ["1"] },
      mysqlDialect,
    ),
    { kind: "column", column: "name", descending: true },
    mysqlDialect,
  )
  assert.match(filtered, /^SELECT \* FROM \(/)
  assert.equal(readSources(filtered, mysqlDialect)?.inner?.trim(), whole)
})
