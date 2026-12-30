import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { computedField, fakeColumn, fakeTable } from "../../core/fakes/index.ts"
import type { ForeignKey, Relation, RelationDetail, RelationKind } from "../../core/index.ts"
import { createTypeRegistry } from "../../pg/types/index.ts"
import { relationLayout, resultLayout, type StructureLayout } from "./sections.ts"

/** Each item as text: the titles of a section, or the cells of a row between bars. */
function textOf({ items, rows }: StructureLayout): string[] {
  assert.equal(new Set(items.map(({ id }) => id)).size, items.length, "Two items have the same id")
  assert.equal(rows.length, items.length)
  return items.map(({ label }, index) => {
    const row = rows[index] ?? null
    return row === null ? label.replace(/ {2,}/g, "  ") : `- ${row.cells.join(" | ")}`
  })
}

const none = { outgoing: [], incoming: [] }
const nothing: RelationDetail = { indexes: [], checks: [], triggers: [] }

function relation(kind: RelationKind = "table"): Relation {
  const columns = [fakeColumn("id", "bigint")]
  return fakeTable({ oid: 1, schema: "public", name: "t", kind, columns, rows: [] }).relation
}

function reference(options: Partial<ForeignKey>): ForeignKey {
  return {
    name: "t_fkey",
    from: { schema: "public", name: "t" },
    columns: ["a"],
    to: { schema: "public", name: "other" },
    referencedColumns: ["id"],
    onUpdate: "no-action",
    onDelete: "no-action",
    ...options,
  }
}

test("a column has its keys, its type, whether it can be null and what fills it", () => {
  const { relation: table } = fakeTable({
    oid: 1,
    name: "t",
    primaryKey: ["id", "line"],
    uniqueKeys: [["code"], ["line", "total"]],
    columns: [
      fakeColumn("id", "bigint", { identity: "always" }),
      fakeColumn("line", "bigint", { identity: "by-default" }),
      fakeColumn("code", "text", { nullable: true, defaultValue: "'a'::text" }),
      fakeColumn("total", "numeric(10,2)", { generated: true }),
      fakeColumn("at", "timestamp with time zone"),
    ],
    rows: [],
  })
  const outgoing = [reference({ columns: ["id"] }), reference({ name: "b", columns: ["at"] })]
  assert.deepEqual(textOf(relationLayout(table, nothing, { outgoing, incoming: [] })).slice(0, 6), [
    "Column  Key  Type  Null  Default",
    "- id | pk fk | bigint | no | always as identity",
    "- line | pk | bigint | no | by default as identity",
    "- code | unique | text | yes | 'a'::text",
    "- total |  | numeric(10,2) | no | generated",
    "- at | fk | timestamptz | no | ",
  ])
})

test("an index has its method, its keys and its condition", () => {
  const index = { name: "i", unique: false, primary: false, method: "btree", keys: ["a", "b DESC"] }
  const detail: RelationDetail = {
    checks: [],
    triggers: [],
    indexes: [
      {
        ...index,
        name: "t_pkey",
        unique: true,
        primary: true,
        definition: "CREATE UNIQUE INDEX t_pkey ON public.t USING btree (id)",
      },
      {
        ...index,
        name: "partial",
        unique: true,
        definition:
          "CREATE UNIQUE INDEX partial ON public.t USING btree (a) INCLUDE (b) WHERE (b > 0)",
      },
      { ...index, name: "unread", definition: "" },
    ],
  }
  const lines = textOf(relationLayout(relation(), detail, none))
  const at = lines.indexOf("Index  Kind  Definition")
  assert.deepEqual(lines.slice(at + 1, at + 4), [
    "- t_pkey | primary | btree (id)",
    "- partial | unique | btree (a) INCLUDE (b) WHERE (b > 0)",
    "- unread |  | btree (a, b DESC)",
  ])
})

test("constraints and triggers have their SQL, without what repeats their name", () => {
  const { relation: table } = fakeTable({
    oid: 1,
    name: "t",
    primaryKey: ["id", "with space"],
    uniqueKeys: [["order"]],
    columns: [fakeColumn("id", "bigint")],
    rows: [],
  })
  const lines = textOf(
    relationLayout(
      table,
      {
        indexes: [],
        checks: [{ name: "t_check", definition: "CHECK (id > 0) NOT VALID" }],
        triggers: [
          {
            name: "Stamp it",
            enabled: true,
            definition:
              'CREATE TRIGGER "Stamp it" BEFORE UPDATE ON public.t FOR EACH ROW EXECUTE FUNCTION f()',
          },
          { name: "off", enabled: false, definition: "CREATE CONSTRAINT TRIGGER off AFTER INSERT" },
          { name: "odd", enabled: true, definition: "something else" },
        ],
      },
      none,
    ),
  )
  assert.deepEqual(lines.slice(4), [
    "Constraint  Definition",
    '- t_pkey | PRIMARY KEY (id, "with space")',
    '- t_order_key | UNIQUE ("order")',
    "- t_check | CHECK (id > 0) NOT VALID",
    "Foreign key",
    "- none",
    "Referenced by",
    "- none",
    "Trigger  State  Definition",
    "- Stamp it | enabled | BEFORE UPDATE ON public.t FOR EACH ROW EXECUTE FUNCTION f()",
    "- off | disabled | AFTER INSERT",
    "- odd | enabled | something else",
  ])
})

describe("foreign keys", () => {
  test("name the other table, its schema when it is another one, and what changes do", () => {
    const outgoing = [
      reference({ name: "one", columns: ["a", "b"], referencedColumns: ["x", "Y"] }),
      reference({
        name: "two",
        to: { schema: "audit", name: "Log" },
        onDelete: "set-null",
        onUpdate: "cascade",
      }),
    ]
    const incoming = ["public", "audit"].map((schema) =>
      reference({
        name: "same",
        from: { schema, name: "child" },
        to: { schema: "public", name: "t" },
      }),
    )
    const layout = relationLayout(relation(), nothing, { outgoing, incoming })
    const lines = textOf(layout)
    const at = lines.indexOf("Foreign key  References  Rule  Name")
    assert.deepEqual(lines.slice(at + 1, at + 6), [
      '- a, b | → other (x, "Y") |  | one',
      '- a | → audit."Log" (id) | delete: set null, update: cascade | two',
      "Referenced by  Column  Name",
      "- ← child (a) | id | same",
      "- ← audit.child (a) | id | same",
    ])
    assert.deepEqual(
      layout.rows.map((row) => row?.target ?? null).filter((target) => target !== null),
      [
        { schema: "public", name: "other" },
        { schema: "audit", name: "Log" },
        { schema: "public", name: "child" },
        { schema: "audit", name: "child" },
      ],
    )
  })
})

test("a view only has the sections that are not empty", () => {
  for (const kind of ["view", "materialized-view"] as const) {
    assert.deepEqual(textOf(relationLayout(relation(kind), nothing, none)), [
      "Column  Type  Null",
      "- id | bigint | no",
    ])
  }
})

test("a result has its columns, even with the same name, and control characters are escapes", () => {
  const fields = [computedField("n", 20), computedField("n", 25), computedField("a\nb", 1700)]
  assert.deepEqual(textOf(resultLayout(fields, createTypeRegistry())), [
    "Column  Type",
    "- n | bigint",
    "- n | text",
    "- a\\nb | numeric",
  ])
})
