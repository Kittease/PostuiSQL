// What the completion offers for MySQL. What it offers for MariaDB too is given to both.
import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { createShopDatabase } from "../../core/fakes/index.ts"
import type { Dialect } from "../../core/index.ts"
import { complete, type SuggestionKind } from "../../sql/complete.ts"
import { tokenize } from "../../sql/tokenizer.ts"
import { mariadbDialect } from "../mariadb/dialect.ts"
import { mysqlDialect } from "./dialect.ts"

const shop = createShopDatabase().snapshot()
const orders = "id customer_id status total currency items shipped_at created_at".split(" ")
const relations = ["customers", "order_items", "orders", "products", "v_monthly_revenue"]

/** What is offered at the `|` of the text. */
function at(marked: string, dialect: Dialect, ...kinds: SuggestionKind[]): string[] {
  const cursor = marked.indexOf("|")
  assert.notEqual(cursor, -1, "the text has no cursor")
  const sql = marked.slice(0, cursor) + marked.slice(cursor + 1)
  return complete(sql, cursor, shop, dialect)
    .suggestions.filter(({ kind }) => kinds.length === 0 || kinds.includes(kind))
    .map(({ text }) => text)
}

const columnCases: [sql: string, columns: string[]][] = [
  ["select | from orders", orders],
  ["select | from `orders`", orders],
  ["select | from `ORDERS`", orders],
  ["select 1 # from customers\n, | from orders", orders],
  ["insert into orders (id) values (1) on duplicate key update |", orders],
  ["insert ignore into orders (|", orders],
  ["replace into orders (|", orders],
  ["update orders set |", orders],
  ["delimiter $$\nselect 1$$\nselect | from orders$$", orders],
  ["select /*!50001 | */ from orders", orders],
  ["select * from orders straight_join customers using (|", ["id", "created_at"]],
]

const keywordCases: [sql: string, first: string[]][] = [
  ["|", ["SELECT", "INSERT INTO", "UPDATE", "DELETE FROM", "REPLACE INTO"]],
  ["select 1; |", ["SELECT", "INSERT INTO"]],
  ["insert |", ["INTO", "IGNORE INTO"]],
  ["insert ignore |", ["INTO"]],
  ["replace |", ["INTO"]],
  ["insert into orders (id) values (1) on duplicate |", ["KEY UPDATE"]],
  ["start |", ["TRANSACTION"]],
  ["show |", ["TABLES", "DATABASES", "COLUMNS FROM"]],
  ["select * from orders |", ["WHERE", "JOIN"]],
  ["select * from orders where id = 1 |", ["AND", "OR"]],
  ["select * from orders group by id |", ["WITH ROLLUP", "HAVING"]],
]

for (const [name, dialect] of [
  ["MySQL", mysqlDialect],
  ["MariaDB", mariadbDialect],
] as const) {
  describe(`for ${name}, the completion offers`, () => {
    for (const [sql, columns] of columnCases) {
      test(`the columns in ${JSON.stringify(sql)}`, () =>
        assert.deepEqual(at(sql, dialect, "column"), columns))
    }

    for (const [sql, first] of keywordCases) {
      test(`the keywords in ${JSON.stringify(sql)}`, () =>
        assert.deepEqual(at(sql, dialect, "keyword").slice(0, first.length), first))
    }

    test("relations, and backquotes to whoever typed one", () => {
      assert.deepEqual(at("select * from |", dialect, "relation").slice(0, 5), relations)
      assert.deepEqual(at("select * from `ord|", dialect, "relation"), [
        "`order_items`",
        "`orders`",
      ])
    })

    test("its functions, and none of PostgreSQL", () => {
      assert.ok(at("select gro|", dialect, "function").includes("group_concat("))
      assert.ok(at("select ifn|", dialect, "function").includes("ifnull("))
      assert.deepEqual(at("select string_agg|", dialect, "function"), [])
      assert.deepEqual(at("select gen_random|", dialect, "function"), [])
    })

    test("nothing in a string, a comment or a variable", () => {
      for (const sql of ["select 'a|", 'select "a|', "select 1 # |", "select 1 -- |", "set @a|"]) {
        assert.deepEqual(at(sql, dialect), [], sql)
      }
    })

    test("no word that it does not know", () => {
      const { completion } = dialect.words
      const offered = [
        ...completion.statementStarts,
        ...completion.queryStarts,
        ...[...completion.clauses.values()].flat(),
      ]
      const unknown = offered.filter((phrase) =>
        tokenize(phrase, dialect).some(({ kind }) => kind === "identifier"),
      )
      // These also name columns, so they are not syntax everywhere.
      assert.deepEqual(unknown, ["ENGINE", "COMMENT"])
    })
  })
}

describe("for MySQL, the completion offers", () => {
  test("what MariaDB does not have", () => {
    assert.ok(at("|", mysqlDialect).includes("TABLE"))
    assert.ok(at("select * from |", mysqlDialect).includes("LATERAL"))
    assert.ok(at("explain |", mysqlDialect).includes("ANALYZE"))
    assert.ok(at("select any|", mysqlDialect).includes("any_value("))
  })

  test("nothing that only MariaDB has", () => {
    assert.ok(!at("insert into orders (id) values (1) |", mysqlDialect).includes("RETURNING"))
    assert.ok(!at("create |", mysqlDialect).includes("SEQUENCE"))
    assert.deepEqual(at("select nextval|", mysqlDialect, "function"), [])
  })
})
