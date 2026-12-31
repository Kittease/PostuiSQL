import assert from "node:assert/strict"
import { test } from "node:test"
import { relationsRead } from "../engines/postgresql/sql.ts"

/** Each statement, and the relations its rows come from. */
const cases: readonly (readonly [string, string])[] = [
  ["SELECT 1", ""],
  ["SELECT * FROM orders;", "orders"],
  ['select * from Audit."Events" e', "audit.Events"],
  ["TABLE orders", "orders"],
  ["SELECT * FROM a, ONLY b AS x, c", "a b c"],
  ["SELECT * FROM a x JOIN a y ON x.id = y.id", "a a"],
  ["SELECT * FROM a NATURAL JOIN b LEFT JOIN c USING (id), d", "a b c d"],
  ["SELECT * FROM a JOIN b ON a.x IS DISTINCT FROM b.x", "a b"],
  ["SELECT * FROM ((a JOIN b ON true) CROSS JOIN c)", "a b c"],
  ["(SELECT * FROM a) LIMIT 1", "a"],
  // Subqueries count where their columns can reach the result, and only there.
  ["SELECT * FROM (SELECT * FROM a ORDER BY x, y) AS q, LATERAL (SELECT * FROM b) r", "a b"],
  ["SELECT (SELECT max(x) FROM a), y FROM a WHERE x IN (SELECT x FROM a) ORDER BY y, a", "a"],
  ["SELECT extract(year FROM a), b FROM c GROUP BY b, c FOR UPDATE", "c"],
  ["SELECT * FROM f(a, b) AS a, ROWS FROM (g(1)) AS b, c", "c"],
  // A query of WITH counts each time it is used.
  ["WITH q AS (SELECT * FROM a), r AS (SELECT * FROM b) SELECT * FROM q", "a"],
  ["WITH q AS (SELECT * FROM a) SELECT * FROM q x JOIN q y USING (id)", "a a"],
  ["WITH q AS (SELECT * FROM a), r AS (SELECT * FROM q) SELECT * FROM q, r", "a a"],
  ["WITH a AS (SELECT * FROM a) SELECT * FROM a", "a"],
  ["WITH q AS (SELECT * FROM a) SELECT * FROM public.q", "public.q"],
  ["WITH RECURSIVE q AS (SELECT * FROM a UNION SELECT q.* FROM q) SELECT * FROM q", "a q"],
  // Changes that return rows.
  ["UPDATE a SET x = 1, y = 2 FROM b WHERE a.id = b.id RETURNING a.x, b", "a b"],
  ["DELETE FROM a USING b, c WHERE a.id = b.id RETURNING *", "a b c"],
  ["INSERT INTO a (x, y) SELECT x, y FROM a RETURNING *", "a"],
  ["INSERT INTO a VALUES (1) ON CONFLICT (x) DO UPDATE SET x = 2 RETURNING *", "a"],
  ["MERGE INTO a USING b ON a.id = b.id WHEN MATCHED THEN UPDATE SET x = 1 RETURNING *", "a b"],
]

for (const [sql, expected] of cases) {
  test(`relationsRead: ${sql}`, () => {
    const paths = relationsRead(sql).map((path) => path.join("."))
    assert.equal(paths.join(" "), expected)
  })
}

test("relationsRead stops on queries that use each other too many times", () => {
  const queries = Array.from({ length: 40 }, (_, index) => {
    const from = index === 0 ? "a, a" : `q${index - 1}, q${index - 1}`
    return `q${index} AS (SELECT * FROM ${from})`
  })
  const paths = relationsRead(`WITH ${queries.join(", ")} SELECT * FROM q39`)
  assert.ok(paths.length > 1 && paths.length <= 1000)
})
