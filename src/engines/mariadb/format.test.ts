// How the formatter lays out what only MariaDB has. The tests of MySQL give the rest to both.
import assert from "node:assert/strict"
import { test } from "node:test"
import { formatSql } from "../../sql/format.ts"
import { mariadbDialect } from "./dialect.ts"

const fixtures: [name: string, before: string, after: string][] = [
  [
    "RETURNING",
    "delete from a where b=1 returning c,d",
    "DELETE FROM a\nWHERE b = 1\nRETURNING c, d",
  ],
  [
    "SET STATEMENT",
    "set statement max_statement_time=1 for select 1",
    "SET STATEMENT max_statement_time = 1 FOR SELECT 1",
  ],
  [
    "the rows of VALUES",
    "select * from (values (1,2),(3,4)) as a",
    "SELECT *\nFROM (VALUES (1, 2), (3, 4)) AS a",
  ],
  ["a comment that it runs", "select /*M!100100 a */ from b", "SELECT /*M!100100 a */\nFROM b"],
  [
    "a block, which stays as it is",
    "begin not atomic delete from a; end",
    "begin not atomic delete from a; end",
  ],
]

for (const [name, before, after] of fixtures) {
  test(`the formatter of MariaDB writes ${name}`, () => {
    assert.equal(formatSql(before, mariadbDialect), after)
    assert.equal(formatSql(after, mariadbDialect), after, "a second time")
  })
}
