// What the statements that follow foreign keys take from the dialect they are given.
import assert from "node:assert/strict"
import { test } from "node:test"
import { inventedDialect } from "../core/fakes/index.ts"
import { type Link, linkedRowsSql, wholeTableSql } from "./linked-rows.ts"
import { referencedRowsSql } from "./referenced-rows.ts"

const relation = { schema: "shop", name: "customers" }

test("the rows that a link leads to are read in the dialect", () => {
  const link: Link = {
    relation,
    columns: ["customer_id"],
    pairs: [{ column: "id", from: "customer_id", field: 0, typeOid: 23 }],
    problem: null,
  }
  assert.equal(wholeTableSql(relation, inventedDialect), "SELECT * FROM `shop`.`customers`")
  assert.match(linkedRowsSql(link, ["42"], inventedDialect), /\nWHERE `id` = "42"$/)
})

test("the rows that a foreign key can point to are looked for in the dialect", () => {
  assert.equal(
    referencedRowsSql({ relation, key: "id", label: "name" }, inventedDialect),
    [
      "SELECT CAST(r.`id` AS CHAR), LEFT(CAST(r.`name` AS CHAR), 200)",
      "FROM `shop`.`customers` AS r",
      "WHERE UPPER(r.`id`) LIKE UPPER(?) OR UPPER(r.`name`) LIKE UPPER(?)",
      "ORDER BY r.`id`",
      "LIMIT 50",
    ].join("\n"),
  )
})
