import assert from "node:assert/strict"
import { test } from "node:test"
import {
  columnField,
  computedField,
  createShopDatabase,
  fakeColumn,
  fakeTable,
} from "../core/fakes/index.ts"
import type { CatalogSnapshot, Field, Relation } from "../core/index.ts"
import { analyzeEditability } from "../engines/postgresql/editability.ts"
import { type Editability, keyOfRow } from "./editability.ts"

const bigint = (name: string) => fakeColumn(name, "bigint")

const extraTables = [
  fakeTable({
    oid: 20_000,
    name: "order_lines",
    columns: [bigint("line_number"), bigint("order_id"), bigint("quantity")],
    primaryKey: ["order_id", "line_number"],
    rows: [],
  }),
  fakeTable({ oid: 20_001, name: "signups", columns: [bigint("email")], rows: [] }),
  fakeTable({
    oid: 20_002,
    name: "sales",
    kind: "materialized-view",
    columns: [bigint("units")],
    rows: [],
  }),
  fakeTable({
    oid: 20_003,
    name: "Odd Names",
    columns: [
      bigint("Id"),
      fakeColumn("order", "text"),
      fakeColumn("total", "bigint", { generated: true }),
    ],
    primaryKey: ["Id"],
    rows: [],
  }),
  fakeTable({
    oid: 20_004,
    schema: "pg_catalog",
    name: "pg_class",
    columns: [bigint("oid")],
    primaryKey: ["oid"],
    rows: [],
  }),
  // Hidden by the table of the same name in `public`.
  fakeTable({
    oid: 20_005,
    schema: "audit",
    name: "orders",
    columns: [bigint("id"), bigint("order_id")],
    primaryKey: ["id"],
    rows: [],
  }),
]

const shop = createShopDatabase().snapshot()
const catalog: CatalogSnapshot = {
  database: shop.database,
  schemas: shop.schemas,
  relations: [...shop.relations, ...extraTables.map(({ relation }) => relation)],
  foreignKeys: shop.foreignKeys,
  enums: shop.enums,
  searchPath: shop.searchPath,
}

function relation(name: string, schema = "public"): Relation {
  const found = catalog.relations.find((one) => one.name === name && one.schema === schema)
  assert.ok(found, name)
  return found
}

/** The fields of some columns of a relation, or of all of them. */
function fieldsOf(table: Relation, ...columns: string[]): Field[] {
  const names = columns.length > 0 ? columns : table.columns.map(({ name }) => name)
  return names.map((name) => {
    const column = table.columns.find((one) => one.name === name)
    assert.ok(column, name)
    return columnField(table, column)
  })
}

/** One text for each column: where it is written, or why it is locked. */
function outcomes({ columns }: Editability): string[] {
  return columns.map((column) =>
    column.kind === "locked"
      ? column.reason
      : `${column.relation.schema}.${column.relation.name}.${column.column}`,
  )
}

const allOf = (table: Relation) =>
  table.columns.map(({ name }) => `${table.schema}.${table.name}.${name}`)

const computed = "The query computes this value: it is not a column of a table"

test("every column of a table with its key is editable, and rows can be added and deleted", () => {
  const orders = relation("orders")
  const result = analyzeEditability(fieldsOf(orders), "SELECT * FROM orders", catalog)
  const key = [{ column: "id", field: 0 }]
  const ref = { schema: "public", name: "orders" }
  assert.deepEqual(outcomes(result), allOf(orders))
  assert.deepEqual(result.columns[2], { kind: "editable", relation: ref, column: "status", key })
  assert.deepEqual(result.rows, { kind: "editable", relation: ref, key })
})

test("in a join, only the tables with their key are editable", () => {
  const sql = "SELECT o.id, o.status, c.name FROM orders o JOIN customers c ON c.id = o.customer_id"
  const orders = fieldsOf(relation("orders"), "id", "status")
  const customers = relation("customers")
  const partial = analyzeEditability([...orders, ...fieldsOf(customers, "name")], sql, catalog)
  assert.deepEqual(outcomes(partial), [
    "public.orders.id",
    "public.orders.status",
    "customers.id is not in the result",
  ])
  const rows = { kind: "locked", reason: "The rows come from several tables: orders and customers" }
  assert.deepEqual(partial.rows, rows)

  const fields = [...orders, ...fieldsOf(customers, "name", "id")]
  const full = analyzeEditability(fields, sql, catalog)
  assert.deepEqual(
    full.columns.map((column) => (column.kind === "editable" ? column.key : null)),
    [0, 0, 3, 3].map((field) => [{ column: "id", field }]),
  )
  assert.deepEqual(full.rows, rows)
})

test("a renamed column is written under its own name", () => {
  const [id, status] = fieldsOf(relation("orders"), "id", "status")
  assert.ok(id && status)
  const fields = [
    { ...status, name: "id" },
    { ...id, name: "number" },
  ]
  const { columns } = analyzeEditability(fields, "SELECT status id, id number FROM orders", catalog)
  assert.deepEqual(columns[0], {
    kind: "editable",
    relation: { schema: "public", name: "orders" },
    column: "status",
    key: [{ column: "id", field: 1 }],
  })
})

test("a composite key has to be complete", () => {
  const lines = relation("order_lines")
  const analyze = (...columns: string[]) =>
    analyzeEditability(fieldsOf(lines, ...columns), "SELECT ... FROM order_lines", catalog)

  const full = analyze()
  assert.deepEqual(full.rows, {
    kind: "editable",
    relation: { schema: "public", name: "order_lines" },
    key: [
      { column: "order_id", field: 1 },
      { column: "line_number", field: 0 },
    ],
  })
  assert.deepEqual(outcomes(analyze("order_id", "quantity")), [
    "order_lines.line_number is not in the result",
    "order_lines.line_number is not in the result",
  ])
  assert.deepEqual(analyze("quantity").rows, {
    kind: "locked",
    reason: "order_lines.order_id and order_lines.line_number are not in the result",
  })
})

test("computed values are locked, and do not prevent deleting the rows of a table", () => {
  const fields = [...fieldsOf(relation("orders"), "id"), computedField("count", 20)]
  const sql = "SELECT id, count(*) FROM orders GROUP BY id"
  const result = analyzeEditability(fields, sql, catalog)
  assert.deepEqual(outcomes(result), ["public.orders.id", computed])
  assert.equal(result.rows.kind, "editable")
})

test("a result without any table column says so", () => {
  const sql = "SELECT count(*) FROM orders"
  assert.deepEqual(analyzeEditability([computedField("count", 20)], sql, catalog), {
    columns: [{ kind: "locked", reason: computed }],
    rows: { kind: "locked", reason: "No column of the result comes from a table" },
  })
  assert.deepEqual(analyzeEditability([], "DELETE FROM orders", catalog), {
    columns: [],
    rows: { kind: "locked", reason: "The statement returned no columns" },
  })
})

for (const [table, reason] of [
  [relation("v_monthly_revenue"), "v_monthly_revenue is a view"],
  [relation("sales"), "sales is a materialized view"],
  [relation("signups"), "signups has no primary key"],
  [relation("pg_class", "pg_catalog"), "pg_class belongs to PostgreSQL itself"],
] as const) {
  test(`locked: ${reason}`, () => {
    const result = analyzeEditability(fieldsOf(table), `SELECT * FROM ${table.name}`, catalog)
    assert.deepEqual(new Set(outcomes(result)), new Set([reason]))
    assert.deepEqual(result.rows, { kind: "locked", reason })
  })
}

test("columns that only the server writes are locked, the others of the table are not", () => {
  const events = relation("events", "audit")
  const result = analyzeEditability(fieldsOf(events), "SELECT * FROM audit.events", catalog)
  assert.deepEqual(outcomes(result), [
    "audit.events.id is always numbered by the server",
    ...allOf(events).slice(1),
  ])
  assert.equal(result.rows.kind, "editable")

  const odd = relation("Odd Names")
  assert.deepEqual(outcomes(analyzeEditability(fieldsOf(odd), 'TABLE "Odd Names"', catalog)), [
    "public.Odd Names.Id",
    "public.Odd Names.order",
    '"Odd Names".total is generated from other columns',
  ])
})

test("a reason names a table as the user has to write it", () => {
  const reasonFor = (table: Relation, column: string) =>
    outcomes(analyzeEditability(fieldsOf(table, column), "SELECT ...", catalog))
  assert.deepEqual(reasonFor(relation("orders", "audit"), "order_id"), [
    "audit.orders.id is not in the result",
  ])
  assert.deepEqual(reasonFor(relation("Odd Names"), "order"), [
    '"Odd Names"."Id" is not in the result',
  ])
})

test("a table joined to itself is locked, because the key may be the one of another row", () => {
  const customers = relation("customers")
  const fields = [...fieldsOf(customers, "id"), ...fieldsOf(customers, "name")]
  const reason = "customers is in the query more than once, so the row to change is uncertain"
  for (const sql of [
    "SELECT a.id, b.name FROM customers a JOIN customers b ON b.id = a.id + 1",
    "SELECT a.id, b.name FROM customers a, public.customers b",
    "WITH c AS (SELECT * FROM customers) SELECT a.id, b.name FROM c a, c b",
  ]) {
    const result = analyzeEditability(fields, sql, catalog)
    assert.deepEqual(outcomes(result), [reason, reason], sql)
    assert.deepEqual(result.rows, { kind: "locked", reason }, sql)
  }
})

test("a table read again by a condition, or one of the same name elsewhere, stays editable", () => {
  const orders = relation("orders")
  for (const sql of [
    "SELECT * FROM orders WHERE total > (SELECT avg(total) FROM orders)",
    "SELECT o.* FROM orders o JOIN audit.orders a ON a.order_id = o.id",
  ]) {
    assert.deepEqual(outcomes(analyzeEditability(fieldsOf(orders), sql, catalog)), allOf(orders))
  }
})

test("a column that is twice in the result uses the first copy of the key", () => {
  const orders = relation("orders")
  const fields = [...fieldsOf(orders, "id"), ...fieldsOf(orders)]
  const result = analyzeEditability(fields, "SELECT id, * FROM orders", catalog)
  assert.deepEqual(outcomes(result), ["public.orders.id", ...allOf(orders)])
  assert.deepEqual(result.rows.kind === "editable" && result.rows.key, [{ column: "id", field: 0 }])
})

test("system columns are locked", () => {
  const [id] = fieldsOf(relation("orders"), "id")
  assert.ok(id)
  const fields = [id, { ...id, name: "ctid", columnNumber: -1 }]
  assert.deepEqual(outcomes(analyzeEditability(fields, "SELECT id, ctid FROM orders", catalog)), [
    "public.orders.id",
    "This is a system column of orders",
  ])
})

test("the number of its rows stands for a missing key, with every column to compare", () => {
  const signups: Relation = {
    ...relation("signups"),
    columns: relation("order_lines").columns,
    rowNumber: { name: "row number", number: -1 },
  }
  const numbered = {
    ...catalog,
    relations: catalog.relations.map((one) => (one.oid === signups.oid ? signups : one)),
  }
  const number: Field = { ...computedField("n"), tableOid: signups.oid, columnNumber: -1 }
  const analyze = (fields: readonly Field[], sql = "SELECT ... FROM signups") =>
    analyzeEditability(fields, sql, numbered)

  const full = analyze([number, ...fieldsOf(signups)])
  const key = [{ column: "row number", field: 0 }]
  assert.deepEqual(outcomes(full), ["This is a system column of signups", ...allOf(signups)])
  assert.deepEqual(full.rows, {
    kind: "editable",
    relation: { schema: "public", name: "signups" },
    key,
  })
  assert.deepEqual(full.columns[1], {
    kind: "editable",
    relation: { schema: "public", name: "signups" },
    column: "line_number",
    key,
    compared: [
      { column: "line_number", field: 1 },
      { column: "order_id", field: 2 },
      { column: "quantity", field: 3 },
    ],
  })

  const reason =
    'signups has no primary key, so its rows can only be changed when signups."row number" and all its columns are in the result'
  for (const fields of [fieldsOf(signups), [number, ...fieldsOf(signups, "quantity")]]) {
    const result = analyze(fields)
    assert.equal(outcomes(result).at(-1), reason)
    assert.deepEqual(result.rows, { kind: "locked", reason })
  }
  const twice = analyze([number, ...fieldsOf(signups)], "SELECT a.n, b.* FROM signups a, signups b")
  assert.match(outcomes(twice).at(-1) ?? "", /in the query more than once/)
})

test("what the catalog does not have yet is locked until it is read again", () => {
  const [id] = fieldsOf(relation("orders"), "id")
  assert.ok(id)
  const reason = "Its table is not in the schema that was read: refresh the schema"
  const unknown = analyzeEditability([{ ...id, tableOid: 99_999 }], "SELECT * FROM t", catalog)
  assert.deepEqual(outcomes(unknown), [reason])
  assert.deepEqual(unknown.rows, { kind: "locked", reason })

  const added = { ...id, name: "new", columnNumber: 99 }
  assert.deepEqual(outcomes(analyzeEditability([id, added], "SELECT * FROM orders", catalog)), [
    "public.orders.id",
    "This column is not in the schema that was read: refresh the schema",
  ])
})

test("keyOfRow reads the key of a row, unless an outer join left it empty", () => {
  const key = [
    { column: "order_id", field: 2 },
    { column: "line_number", field: 0 },
  ]
  assert.deepEqual(keyOfRow(key, ["1", "x", "42"]), [
    { column: "order_id", value: "42" },
    { column: "line_number", value: "1" },
  ])
  assert.equal(keyOfRow(key, [null, "x", "42"]), null)
  assert.equal(keyOfRow(key, ["1", "x"]), null)
})
