// What the completion offers for MariaDB and not for MySQL. The tests of MySQL give the rest to both.
import assert from "node:assert/strict"
import { test } from "node:test"
import { createShopDatabase } from "../../core/fakes/index.ts"
import { complete } from "../../sql/complete.ts"
import { mariadbDialect } from "./dialect.ts"

const shop = createShopDatabase().snapshot()

/** What is offered at the end of the text. */
function after(sql: string): string[] {
  return complete(sql, sql.length, shop, mariadbDialect).suggestions.map(({ text }) => text)
}

test("RETURNING, and then the columns", () => {
  assert.ok(after("insert into orders (id) values (1) ").includes("RETURNING"))
  assert.ok(after("delete from orders where id = 1 ").includes("RETURNING"))
  assert.equal(after("delete from orders where id = 1 returning ")[0], "id")
})

test("sequences, and what replaces a table", () => {
  assert.ok(after("create ").includes("SEQUENCE"))
  assert.ok(after("create ").includes("OR REPLACE TABLE"))
  assert.equal(after("select nextv")[0], "nextval(")
})

test("ANALYZE, which runs a statement", () => {
  assert.ok(after("").includes("ANALYZE"))
  assert.ok(after("analyze ").includes("SELECT"))
  assert.ok(!after("explain ").includes("ANALYZE"))
})

test("nothing that only MySQL has", () => {
  assert.ok(!after("").includes("TABLE"))
  assert.ok(!after("select * from ").includes("LATERAL"))
  assert.ok(!after("select any").includes("any_value("))
})
