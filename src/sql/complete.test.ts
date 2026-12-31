import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { timeLimit } from "../../test/helpers/speed.ts"
import { createShopDatabase, fakeColumn, fakeTable } from "../core/fakes/index.ts"
import type { CatalogSnapshot } from "../core/index.ts"
import { complete } from "../engines/postgresql/sql.ts"
import type { Completion, SuggestionKind } from "./complete.ts"

const shop = createShopDatabase().snapshot()

const orders = "id customer_id status total currency items shipped_at created_at".split(" ")
const customers = "id email name country vip tags created_at".split(" ")
const products = "id sku name price stock category".split(" ")
const publicRelations = ["customers", "order_items", "orders", "products", "v_monthly_revenue"]

/** The shop, with names that need quotes and a table hidden by another of the same name. */
function createOddCatalog(): CatalogSnapshot {
  const database = createShopDatabase()
  const text = (name: string) => fakeColumn(name, "text")
  const table = (oid: number, schema: string, name: string, columns: string[]) =>
    fakeTable({ oid, schema, name, columns: columns.map(text), rows: [] })
  database.tables.push(
    table(17000, "public", "Odd Names", ["Id", "order", "with space", 'with "quotes"', "été"]),
    table(17001, "audit", "orders", ["archived_at"]),
    table(17002, "Old Data", "events", ["at"]),
    table(17003, "pg_catalog", "pg_class", ["relname"]),
    fakeTable({
      oid: 17004,
      name: "invoices",
      columns: [text("net"), fakeColumn("gross", "text", { generated: true })],
      rows: [],
    }),
  )
  return database.snapshot()
}

const odd = createOddCatalog()

/** Completes at the `|` of the text. */
function at(marked: string, catalog: CatalogSnapshot | null = shop): Completion {
  const cursor = marked.indexOf("|")
  assert.notEqual(cursor, -1, "the text has no cursor")
  return complete(marked.slice(0, cursor) + marked.slice(cursor + 1), cursor, catalog)
}

function texts(completion: Completion, ...kinds: SuggestionKind[]): string[] {
  return completion.suggestions
    .filter(({ kind }) => kinds.length === 0 || kinds.includes(kind))
    .map(({ text }) => text)
}

/** The text after the first suggestion is accepted. */
function accept(marked: string, catalog: CatalogSnapshot | null = shop): string {
  const { start, end, suggestions } = at(marked, catalog)
  const sql = marked.replace("|", "")
  return sql.slice(0, start) + (suggestions[0]?.text ?? "") + sql.slice(end)
}

describe("columns in an expression", () => {
  const joined = ["o.id", ...orders.slice(1, -1), "o.created_at"]
  const cases: [name: string, sql: string, columns: string[]][] = [
    ["a FROM after the cursor", "select | from orders o", orders],
    ["no alias", "select | from orders", orders],
    ["a schema", "select | from public.orders", orders],
    ["a name in upper case", "SELECT | FROM ORDERS", orders],
    ["a relation that is not there", "select | from nothing", []],
    ["after a comma", "select id, | from orders", orders],
    ["in a function", "select sum(|) from orders", orders],
    ["in WHERE", "select * from orders where |", orders],
    ["after an operator", "select * from orders where total > |", orders],
    ["in GROUP BY", "select 1 from orders group by |", orders],
    ["in HAVING", "select 1 from orders group by 1 having |", orders],
    ["in UPDATE ... WHERE", "update orders set total = 1 where |", orders],
    ["in the value of SET", "update orders set total = |", orders],
    ["in DELETE", "delete from orders where |", orders],
    ["in RETURNING", "insert into orders (id) select id from products returning |", orders],
    ["in ALTER TABLE", "alter table orders drop column |", orders],
    ["after extract(... FROM", "select extract(year from |) from orders", orders],
    ["after IS DISTINCT FROM", "select * from orders where id is distinct from |", orders],
    [
      "two relations: what both have is qualified",
      "select | from orders o join customers c on true",
      [...joined, "c.id", ...customers.slice(1, -1), "c.created_at"],
    ],
    [
      "a list of relations",
      "select | from orders o, products p",
      ["o.id", ...orders.slice(1), "p.id", ...products.slice(1)],
    ],
    [
      "a relation after the condition of a join",
      "select p.| from orders o join customers c on o.id = c.id, products p",
      products,
    ],
    ["DELETE ... USING", "delete from orders o using products p where p.|", products],
    ["the first query of a UNION", "select | from orders union select 1 from products", orders],
    ["the last query of a UNION", "select 1 from orders union select | from products", products],
    ["the query of an INSERT", "insert into orders select | from products", products],
    ["the statement under the cursor", "select 1 from orders; select | from products", products],
    [
      "a sub-select sees the query around it",
      "select * from customers where exists (select 1 from order_items where |)",
      [
        ...["id", "order_id", "product_id", "quantity", "unit_price"],
        ...["customers.id", ...customers.slice(1)],
      ],
    ],
    [
      "a query in FROM does not see its neighbours",
      "select * from customers c, (select | from products) p",
      products,
    ],
    [
      "a LATERAL query does",
      "select * from customers c, lateral (select | from products) p",
      [...products, "c.id", "email", "c.name", "country", "vip", "tags", "created_at"],
    ],
    ["VALUES reads no column", "insert into orders (id) values (|)", []],
    [
      "the names given in the SELECT list",
      "select sum(total) as revenue from orders order by |",
      [...orders, "revenue"],
    ],
    ["no FROM yet and nothing typed", "select |", []],
  ]
  for (const [name, sql, columns] of cases) {
    test(name, () => assert.deepEqual(texts(at(sql), "column"), columns))
  }

  test("before FROM is written, columns come from every relation", () => {
    const [first] = at("select cust|").suggestions
    assert.equal(first?.text, "customer_id")
    assert.equal(first?.detail, "bigint · orders")
  })

  test("the detail is the type", () => {
    assert.equal(at("select tot| from orders").suggestions[0]?.detail, "numeric(10,2)")
  })
})

describe("members", () => {
  // Only the members are offered: these are whole lists.
  const cases: [name: string, sql: string, expected: string[]][] = [
    ["an alias", "select o.| from orders o", orders],
    ["an alias, FROM on the next line", "select o.|\nfrom orders o", orders],
    ["an alias with AS", "select o.| from orders as o", orders],
    ["an alias in upper case", "select O.| from orders o", orders],
    ["a quoted alias", 'select "O".| from orders "O"', orders],
    ["an alias after the relation", "select * from orders o where o.|", orders],
    ["a relation", "select orders.| from orders", orders],
    ["a relation with its schema", "select public.orders.| from public.orders", orders],
    ["the beginning of a column", "select o.curr| from orders o", ["currency"]],
    ["one of two relations", "select c.| from orders o join customers c on true", customers],
    ["a relation without FROM", "select orders.|", orders],
    ["an unknown name", "select x.| from orders o", []],
    ["a relation that has an alias", "select orders.| from orders o", []],
    ["a schema in FROM", "select * from audit.|", ["events"]],
    ["a schema and the beginning of a name", "select * from public.cus|", ["customers"]],
    ["a schema after a comma", "select * from orders, audit.|", ["events"]],
    ["a schema after UPDATE", "update public.|", publicRelations],
    [
      "excluded",
      "insert into products (id) values (1) on conflict (id) do update set sku = excluded.|",
      products,
    ],
    ["the source of a MERGE", "merge into orders o using products p on p.|", products],
    ["a field of a value", "select (o.items).| from orders o", []],
    [
      "a WITH query",
      "with t as (select id, sum(total) as revenue, count(*) from orders) select t.| from t",
      ["id", "revenue", "count"],
    ],
    ["a WITH query with names", "with t (a, b) as (select 1, 2) select t.| from t", ["a", "b"]],
    ["a WITH query with *", "with t as (select * from products) select t.| from t", products],
    [
      "a WITH query that changes data",
      "with t as (delete from orders returning id, total) select t.| from t",
      ["id", "total"],
    ],
    [
      "a recursive query",
      "with recursive t as (select id from orders union select t.id from t) select t.| from t",
      ["id"],
    ],
    ["a sub-select", "select s.| from (select id, o.total t from orders o) s", ["id", "t"]],
    ["named columns", "select v.| from (values (1, 2)) as v(a, b)", ["a", "b"]],
  ]
  for (const [name, sql, expected] of cases) {
    test(name, () => assert.deepEqual(texts(at(sql)), expected))
  }

  test("a query that reads itself without end is given up", () => {
    assert.deepEqual(texts(at("with t as (select * from t) select t.| from t")), [])
  })
})

describe("relations", () => {
  const relations = [...publicRelations, "audit.events"]
  const cases: [name: string, sql: string][] = [
    ["FROM", "select * from |"],
    ["FROM alone", "from |"],
    ["a comma in FROM", "select * from orders o, |"],
    ["JOIN", "select * from orders join |"],
    ["INSERT INTO", "insert into |"],
    ["UPDATE", "update |"],
    ["DELETE FROM", "delete from |"],
    ["TRUNCATE", "truncate |"],
    ["ALTER TABLE", "alter table |"],
    ["DROP TABLE IF EXISTS", "drop table if exists |"],
    ["FROM in a sub-select", "select * from orders where id in (select id from |)"],
    ["FROM before WHERE", "select * from | where id = 1"],
  ]
  for (const [name, sql] of cases) {
    test(`after ${name}`, () => assert.deepEqual(texts(at(sql), "relation"), relations))
  }

  test("nothing after CREATE TABLE, whose name is new", () => {
    assert.deepEqual(texts(at("create table |"), "relation"), [])
  })

  test("schemas are offered, those of the system once something is typed", () => {
    assert.deepEqual(texts(at("from |"), "schema"), ["audit", "public"])
    assert.deepEqual(texts(at("from inf|"), "schema"), ["information_schema"])
  })

  test("a relation is found by its name or its schema", () => {
    assert.equal(accept("from eve|"), "from audit.events")
    assert.equal(accept("from aud|"), "from audit.events")
  })

  test("a relation hidden by another one keeps its schema", () => {
    const found = texts(at("from orders|", odd), "relation")
    assert.deepEqual(found.slice(0, 2), ["orders", "audit.orders"])
  })

  test("the search path decides which names are bare", () => {
    const found = texts(at("from |", { ...shop, searchPath: ["audit"] }), "relation")
    assert.deepEqual(found, ["events", ...publicRelations.map((name) => `public.${name}`)])
  })

  test("the relations of the system come once something is typed", () => {
    assert.ok(!texts(at("from |", odd)).includes("pg_class"))
    assert.equal(accept("from pg_cl|", odd), "from pg_class")
  })

  test("queries named by WITH come first", () => {
    const { suggestions } = at("with recent as (select 1) select * from |")
    assert.equal(suggestions[0]?.text, "recent")
    assert.equal(suggestions[0]?.detail, "with query")
  })

  test("the detail says what it is", () => {
    const { suggestions } = at("from v_|")
    assert.equal(suggestions[0]?.detail, "view")
  })

  test("functions that return rows can be read from", () => {
    assert.equal(accept("select * from gen|"), "select * from generate_series(")
    assert.deepEqual(texts(at("update gen|"), "function"), [])
  })
})

describe("columns to write", () => {
  const cases: [name: string, sql: string, expected: string[]][] = [
    ["the list of an INSERT", "insert into products (|)", products],
    ["what is not in the list yet", "insert into products (id, sku, |)", products.slice(2)],
    ["SET", "update products set |", products],
    ["SET after a comma", "update products set sku = 'a', |", products],
    ["ON CONFLICT", "insert into products (id) values (1) on conflict (|)", products],
    [
      "DO UPDATE SET",
      "insert into products (id) values (1) on conflict (id) do update set |",
      products,
    ],
    ["what both sides of USING have", "select * from orders join products using (|)", ["id"]],
  ]
  for (const [name, sql, expected] of cases) {
    test(name, () => assert.deepEqual(texts(at(sql)), expected))
  }

  test("a generated column cannot be written", () => {
    assert.deepEqual(texts(at("insert into invoices (|)", odd)), ["net"])
    assert.deepEqual(texts(at("select | from invoices", odd), "column"), ["net", "gross"])
  })
})

describe("quotes", () => {
  const cases: [name: string, sql: string, accepted: string][] = [
    ["a relation that needs them", "from odd|", 'from "Odd Names"'],
    ["a column in capitals", 'select i| from "Odd Names"', 'select "Id" from "Odd Names"'],
    ["a reserved word", 'select ord| from "Odd Names"', 'select "order" from "Odd Names"'],
    [
      "a quote in the name",
      'select quo| from "Odd Names"',
      'select "with ""quotes""" from "Odd Names"',
    ],
    ["a schema that needs them", 'from "Old Data".e|', 'from "Old Data".events'],
    ["an open quote", 'select * from "odd|', 'select * from "Odd Names"'],
    [
      "an open quote before more names",
      'select "or| from "Odd Names"',
      'select "order"from "Odd Names"',
    ],
    ["a closed quote", 'select "or|" from "Odd Names"', 'select "order" from "Odd Names"'],
    ["a member", 'select o."wi| from "Odd Names" o', 'select o."with space"from "Odd Names" o'],
    ["a name that needs none, typed with one", 'from "invo|', 'from "invoices"'],
  ]
  for (const [name, sql, accepted] of cases) {
    // What follows an open quote is compared without its spaces.
    const compact = (text: string) => text.replaceAll('" from', '"from')
    test(name, () => assert.equal(compact(accept(sql, odd)), compact(accepted)))
  }

  test("only names are offered in quotes", () => {
    const { suggestions } = at('select "|" from orders')
    assert.ok(suggestions.every(({ kind }) => kind === "column" || kind === "relation"))
    assert.equal(suggestions[0]?.text, '"id"')
  })
})

describe("places with nothing to suggest", () => {
  const cases: [name: string, sql: string][] = [
    ["a string", "select 'or|' from orders"],
    ["an open string", "select * from orders where status = 'pa|"],
    ["an escape string", "select E'a\\'|' from orders"],
    ["a dollar quote", "do $$ select | $$"],
    ["a line comment", "select 1 -- or|"],
    ["a line comment before more lines", "select -- |\n from orders"],
    ["a block comment", "select /* or| */ 1 from orders"],
    ["an open block comment", "select 1 /* or|"],
    ["a number", "select 12| from orders"],
    ["a named parameter", "select :na| from orders"],
    ["a positional parameter", "select $1| from orders"],
    ["the end of a quoted name", 'select "id"| from orders'],
    ["a new alias", "select id as | from orders"],
    ["a type", "select id::| from orders"],
    ["a count of rows", "select * from orders limit |"],
  ]
  for (const [name, sql] of cases) {
    test(name, () => assert.deepEqual(texts(at(sql)), []))
  }

  test("a comment or a string elsewhere changes nothing", () => {
    const sql = "select /* from products */ 'from products', | -- x\n from orders"
    assert.deepEqual(texts(at(sql), "column"), orders)
  })
})

describe("keywords and functions", () => {
  const first: [sql: string, text: string][] = [
    ["sel|", "SELECT"],
    ["select 1; ins|", "INSERT INTO"],
    ["select * |", "FROM"],
    ["select * f|", "FROM"],
    ["select * from orders |", "WHERE"],
    ["select * from orders o wh|", "WHERE"],
    ["select * from orders o left|", "LEFT JOIN"],
    ["select * from orders o join customers c |", "ON"],
    ["select * from orders where id = 1 |", "AND"],
    ["select * from orders gr|", "GROUP BY"],
    ["select * from orders group |", "BY"],
    ["select * from orders order by id |", "DESC"],
    ["select * from orders where id is |", "NULL"],
    ["update orders |", "SET"],
    ["insert into orders (id) |", "VALUES"],
    ["insert |", "INTO"],
    ["with t as (|", "SELECT"],
    ["with t as (select 1) |", "SELECT"],
    ["create view v as |", "SELECT"],
    ["explain |", "SELECT"],
    ["select * from (|", "SELECT"],
    ["select coa|", "coalesce("],
    ["select cas| from orders", "CASE"],
    ["select now| from orders", "now()"],
    ["select coal|(id) from orders", "coalesce"],
  ]
  for (const [sql, text] of first) {
    test(`${sql} gives ${text}`, () => assert.equal(texts(at(sql))[0], text))
  }

  test("after a value, neither columns nor functions are offered", () => {
    assert.deepEqual(texts(at("select id | from orders"), "column", "function"), [])
  })

  test("without a catalog, keywords and functions remain", () => {
    assert.deepEqual(texts(at("sel|", null)), ["SELECT"])
    assert.equal(texts(at("select coa|", null))[0], "coalesce(")
    assert.deepEqual(texts(at("select o.| from orders o", null)), [])
    assert.deepEqual(texts(at("select | from orders", null), "column"), [])
  })
})

describe("ranking", () => {
  test("columns in scope, then the other names, functions and keywords", () => {
    const kinds = at("select | from orders o").suggestions.map(({ kind }) => kind)
    const order = ["column", "relation", "function", "keyword"]
    assert.deepEqual([...new Set(kinds)], order)
    assert.deepEqual(
      kinds,
      kinds.toSorted((a, b) => order.indexOf(a) - order.indexOf(b)),
    )
  })

  test("what starts with the text, then a word that does, then the letters in order", () => {
    assert.deepEqual(texts(at("select id| from orders"), "column"), ["id", "customer_id"])
    assert.deepEqual(texts(at("select o.at| from orders o")), [
      "shipped_at",
      "created_at",
      "status",
    ])
    assert.deepEqual(texts(at("select cid| from orders"), "column"), ["customer_id"])
  })

  test("a function that starts with the text comes before a column that contains it", () => {
    const found = texts(at("select to_c| from orders"))
    assert.equal(found[0], "to_char(")
    assert.deepEqual(texts(at("select a| from orders")).slice(0, 1), ["avg("])
    assert.ok(texts(at("select a| from orders")).includes("shipped_at"))
  })

  test("a column comes before a function when both start with the text", () => {
    const found = texts(at("select to| from orders"))
    assert.equal(found[0], "total")
    assert.ok(found.includes("to_char(") && found.includes("TO"))
  })

  test("nothing is offered twice", () => {
    for (const sql of ["select | from orders o", "from |", "select a|", "|"]) {
      const found = at(sql).suggestions.map(({ kind, text }) => `${kind} ${text}`)
      assert.deepEqual(found, [...new Set(found)])
    }
  })
})

describe("the range to replace", () => {
  const cases: [name: string, sql: string, start: number, end: number][] = [
    ["nothing typed", "select |", 7, 7],
    ["a word", "select cus|", 7, 10],
    ["a word, up to the cursor only", "select cus|tomer_id from orders", 7, 10],
    ["after a dot", "select o.cu| from orders o", 9, 11],
    ["an open quote", 'select "cu|', 7, 10],
    ["a closed quote", 'select "cu|" from orders', 7, 11],
    ["in a string", "select 'a|'", 9, 9],
  ]
  for (const [name, sql, start, end] of cases) {
    test(name, () => {
      const completion = at(sql)
      assert.deepEqual([completion.start, completion.end], [start, end])
    })
  }
})

test("any cursor in any beginning of a statement is accepted", () => {
  const sql = `with t (a) as (select o.id, 'x' from "orders" o /* c */ where o.id in (1, 2))
    insert into orders (id, total) select t.a, sum(b.total)::int from t join public.orders b
    using (id) group by 1 on conflict (id) do update set total = excluded.total returning *; -- end`
  for (let end = 0; end <= sql.length; end += 1) {
    const { start, end: stop } = complete(sql.slice(0, end), end, shop)
    assert.ok(start <= end && stop === end)
    const whole = complete(sql, end, shop)
    assert.ok(whole.start <= end && whole.end >= end)
  }
})

test("the suggestions are ready in under 10 ms", () => {
  const sql = "select | from orders o join customers c on o.customer_id = c.id where o.id > 1"
  at(sql)
  let best = Number.POSITIVE_INFINITY
  for (let run = 0; run < 20; run += 1) {
    const start = performance.now()
    at(sql)
    best = Math.min(best, performance.now() - start)
  }
  assert.ok(best < timeLimit(10), `took ${best} ms`)
})
