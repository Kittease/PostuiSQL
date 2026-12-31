// Not run natively: scriptc compiles deepEqual only for two values of the same type.
// Runs both forms of the statements on the server: what is shown must do what is sent.
import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { createTestDatabase } from "../../test/helpers/db.ts"
import type { Column, ForeignKey, Relation, RelationRef } from "../core/catalog.ts"
import type { Change, OriginalValue } from "../core/change.ts"
import { quoteIdentifier, quoteLiteral } from "../core/quote.ts"
import type { Value } from "../core/result.ts"
import {
  buildChangeSet,
  type ChangeCatalog,
  type ChangeStatement,
} from "../engines/postgresql/changes.ts"

const db = createTestDatabase()

db.psql(`
  CREATE TABLE public.rare_types (
    id integer PRIMARY KEY, a_json json, some_json json[], an_xml xml, a_jsonpath jsonpath,
    a_point point, a_path path, a_box box, a_polygon polygon, a_circle circle, some_boxes box[],
    a_line line, an_lseg lseg, a_money money, a_bit bit(3), a_varbit varbit, a_macaddr macaddr,
    a_cidr cidr, a_timetz timetz, a_tsvector tsvector, a_tsquery tsquery, a_name name,
    a_char "char", a_padded char(5), an_oid oid, a_class regclass, a_type regtype
  );
  INSERT INTO public.rare_types VALUES
    (1, '{"a":  1}', ARRAY['{}', '[1]']::json[], '<a>1</a>', '$.a', '(1,2)', '((0,0),(1,1))',
     '(2,2),(0,0)', '((0,0),(1,1),(2,0))', '<(0,0),1>', '{(1,1),(0,0)}', '{1,2,3}',
     '[(0,0),(1,1)]', '1234.50', '101', '1', '08:00:2b:01:02:03', '10.0.0.0/8', '10:00+02',
     'a b', 'a & b', 'x', 'c', 'ab', 42, 'public.orders', 'integer'),
    (2, '{"a": 1}', ARRAY['{}', '[2]']::json[], '<a>2</a>', '$.b', '(1,3)', '((5,5),(6,7))',
     '(4,1),(0,0)', '((9,9),(1,1),(2,0))', '<(5,5),1>', '{(2,0.5),(0,0)}', '{1,2,4}',
     '[(0,0),(1,2)]', '-0.01', '100', '11', '08:00:2b:01:02:04', '10.0.0.0/9', '10:00+03',
     'a c', 'a | b', 'y', 'd', 'abc', 43, 'public."Odd Names"', 'text');
  INSERT INTO public.rare_types (id) VALUES (3)`)

const catalog = readCatalog()

/** Reads what the builder needs from the catalog of the server. */
function readCatalog(): ChangeCatalog {
  const json = db.psql(`
    SELECT json_agg(json_build_object(
      'schema', c.relnamespace::regnamespace::text, 'name', c.relname, 'columns', (
        SELECT json_agg(json_build_object('name', attname, 'typeOid', atttypid::bigint) ORDER BY attnum)
        FROM pg_attribute WHERE attrelid = c.oid AND attnum > 0 AND NOT attisdropped)))
    FROM pg_class AS c
    WHERE c.relkind = 'r' AND c.relnamespace IN ('public'::regnamespace, 'audit'::regnamespace)`)
  const keys = db.psql(`
    SELECT json_agg(json_build_object(
      'from', json_build_object('schema', f.relnamespace::regnamespace::text, 'name', f.relname),
      'to', json_build_object('schema', t.relnamespace::regnamespace::text, 'name', t.relname),
      'columns', (SELECT json_agg(attname) FROM pg_attribute
                  WHERE attrelid = f.oid AND attnum = ANY (k.conkey))))
    FROM pg_constraint AS k
      JOIN pg_class AS f ON f.oid = k.conrelid
      JOIN pg_class AS t ON t.oid = k.confrelid
    WHERE k.contype = 'f'`)
  return {
    relations: JSON.parse(json) as Relation[],
    foreignKeys: JSON.parse(keys) as ForeignKey[],
  }
}

/** Every row of a table, with the text the server sends for each value. */
function readRows(relation: RelationRef): OriginalValue[][] {
  const columns = catalog.relations.find(({ name }) => name === relation.name)?.columns as Column[]
  const cells = columns.map(({ name }) => {
    const column = quoteIdentifier(name)
    return `json_build_object('column', ${quoteLiteral(name)}, 'value',
      CASE WHEN num_nulls(${column}) = 0 THEN format('%s', ${column}) END)`
  })
  const table = `${quoteIdentifier(relation.schema)}.${quoteIdentifier(relation.name)}`
  return JSON.parse(
    db.psql(`SELECT json_agg(json_build_array(${cells.join()}) ORDER BY id) FROM ${table}`),
  ) as OriginalValue[][]
}

const bound = (value: Value) => (value === null ? "NULL" : quoteLiteral(value))

/** Runs the parameterised form. As on the wire, the server infers the types of the parameters. */
function sent({ sql, params }: ChangeStatement): string {
  const values = params.length === 0 ? "" : `(${params.map(bound).join(", ")})`
  return `PREPARE one AS ${sql};\nEXECUTE one${values};\nDEALLOCATE one;`
}

const shown = ({ display }: ChangeStatement) => `${display};`

/** Runs statements, prints how many rows each changed and what it returned, and undoes them. */
function outcome(statements: readonly ChangeStatement[], form: (one: ChangeStatement) => string) {
  const script = statements.map(
    // psql counts the rows of EXECUTE as those of the statement it runs.
    (statement) => `${form(statement).replace("\nDEALLOCATE one;", "")}
      \\echo rows :ROW_COUNT
      DEALLOCATE ALL;`,
  )
  return db.psql(`BEGIN;\n${script.join("\n")}\nROLLBACK;`)
}

const counts = (output: string) => output.match(/^rows \d+$/gm)

for (const name of ["type_samples", "rare_types"]) {
  describe(`every type of ${name}`, () => {
    const relation = { schema: "public", name }
    const rows = readRows(relation).map(([id, ...others]) => ({
      key: [id as OriginalValue],
      others,
    }))
    const nextTo = (index: number) => rows[(index + 1) % rows.length] as (typeof rows)[number]

    test("both forms write and match the same values", () => {
      const changes = rows.flatMap(({ key, others }, index): Change[] => {
        const next = nextTo(index).others
        const edits = others.map(({ column, value }, at) => ({
          column,
          from: value,
          to: { kind: "value" as const, value: next[at]?.value ?? null },
        }))
        const values = [{ column: "id", value: String(100 + index) }, ...others].map(
          ({ column, value }) => ({ column, to: { kind: "value" as const, value } }),
        )
        return [
          { kind: "update", id: `update ${index}`, relation, key, edits },
          { kind: "insert", id: `insert ${index}`, relation, values },
        ]
      })
      const { statements } = buildChangeSet(changes, catalog)
      const output = outcome(statements, sent)
      assert.deepEqual(
        counts(output),
        changes.map(() => "rows 1"),
      )
      assert.equal(outcome(statements, shown), output)

      const deletes = rows.map(
        ({ key, others }, index): Change => ({
          kind: "delete",
          id: `delete ${index}`,
          relation,
          key,
          original: others,
        }),
      )
      const deletion = buildChangeSet(deletes, catalog).statements
      const ones = deletes.map(() => "rows 1")
      assert.deepEqual(counts(outcome(deletion, sent)), ones)
      assert.deepEqual(counts(outcome(deletion, shown)), ones)
    })

    test("a value that changed in any column stops both forms", () => {
      const changes = rows.flatMap(({ key, others }, index) =>
        others.flatMap(({ column, value }, at): Change[] => {
          const stale = nextTo(index).others[at]?.value ?? null
          return stale === value
            ? []
            : [
                {
                  kind: "delete",
                  id: `${index} ${column}`,
                  relation,
                  key,
                  original: [{ column, value: stale }],
                },
              ]
        }),
      )
      const statements = changes.flatMap((change) => buildChangeSet([change], catalog).statements)
      assert.ok(statements.length > rows.length)
      const none = changes.map(() => "rows 0")
      assert.deepEqual(counts(outcome(statements, sent)), none)
      assert.deepEqual(counts(outcome(statements, shown)), none)
    })
  })
}

test("a row of a large table is found with its index", () => {
  const change: Change = {
    kind: "update",
    id: "1",
    relation: { schema: "audit", name: "events" },
    key: [{ column: "id", value: "500000" }],
    edits: [{ column: "actor", from: null, to: { kind: "value", value: "me" } }],
  }
  const [statement] = buildChangeSet([change], catalog).statements
  assert.match(db.psql(`EXPLAIN ${statement?.display}`), /Index Scan using events_pkey/)
})

test("the server accepts parents and children queued in the wrong order", () => {
  const add = (name: string, values: Record<string, string>): Change => ({
    kind: "insert",
    id: `insert ${name}`,
    relation: { schema: "public", name },
    values: Object.entries(values).map(([column, value]) => ({
      column,
      to: { kind: "value", value },
    })),
  })
  const drop = (name: string, key: Record<string, string>): Change => ({
    kind: "delete",
    id: `delete ${name}`,
    relation: { schema: "public", name },
    key: Object.entries(key).map(([column, value]) => ({ column, value })),
    original: [],
  })
  const line = { order_id: "-1", line_number: "1" }
  const inserts = [
    add("order_line_returns", { id: "-1", ...line, returned_at: "2026-01-01" }),
    add("order_lines", { ...line, product_id: "1", quantity: "1", unit_price: "1" }),
    add("orders", { id: "-1", customer_id: "-1", total: "1" }),
    add("customers", {
      id: "-1",
      external_id: "00000000-0000-0000-0000-00000000000f",
      email: "new@example.com",
      name: "New",
      country: "FR",
    }),
  ]
  const deletes = [
    drop("customers", { id: "-1" }),
    drop("orders", { id: "-1" }),
    drop("order_lines", line),
    drop("order_line_returns", { id: "-1" }),
  ]
  const run = (changes: readonly Change[]) => buildChangeSet(changes, catalog).statements
  const statements = [...run(inserts), ...run(deletes)]
  for (const form of [sent, shown]) {
    assert.deepEqual(
      counts(outcome(statements, form)),
      statements.map(() => "rows 1"),
    )
  }
})
