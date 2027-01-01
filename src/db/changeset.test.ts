import assert from "node:assert/strict"
import { describe, test } from "node:test"
import type { Column, ForeignKey, Relation, RelationRef } from "../core/catalog.ts"
import type { CellEdit, Change, NewValue, OriginalValue } from "../core/change.ts"
import { RefusedError } from "../core/errors.ts"
import { quoteLiteral } from "../core/quote.ts"
import type { Value } from "../core/result.ts"
import {
  buildChangeSet,
  buildComparison,
  type ChangeCatalog,
} from "../engines/postgresql/changes.ts"

const oids = {
  bool: 16,
  int8: 20,
  int4: 23,
  text: 25,
  json: 114,
  box: 603,
  real: 700,
  numeric: 1700,
}
type TypeName = keyof typeof oids

const at = (name: string, schema = "public"): RelationRef => ({ schema, name })

function table(name: string, columns: Record<string, TypeName>, schema = "public"): Relation {
  return {
    ...at(name, schema),
    oid: 1,
    kind: "table",
    estimatedRows: null,
    columns: Object.entries(columns).map(
      ([column, type], index): Column => ({
        number: index + 1,
        name: column,
        typeOid: oids[type],
        typeName: type,
        nullable: true,
        defaultValue: null,
        identity: null,
        generated: false,
      }),
    ),
    primaryKey: null,
    uniqueKeys: [],
    rowSecurity: { enabled: false, forced: false, policies: [] },
  }
}

function reference(from: string, column: string, to: string): ForeignKey {
  return {
    name: `${from}_${column}_fkey`,
    from: at(from),
    columns: [column],
    to: at(to),
    referencedColumns: ["id"],
    onUpdate: "no-action",
    onDelete: "no-action",
  }
}

const shop: ChangeCatalog = {
  relations: [
    table("customers", { id: "int8", name: "text", vip: "bool" }),
    table("orders", { id: "int8", customer_id: "int8", status: "text", total: "numeric" }),
    table("order_lines", { order_id: "int8", line_number: "int4", quantity: "int4" }),
    table("returns", { id: "int8", order_id: "int8", line_number: "int4" }),
    table("samples", { id: "int4", ratio: "real", doc: "json", area: "box" }),
    table("Odd Names", { Id: "int4", 'say "hi"': "text", order: "text" }, "My Schema"),
  ],
  foreignKeys: [
    reference("orders", "customer_id", "customers"),
    reference("order_lines", "order_id", "orders"),
    reference("returns", "order_id", "order_lines"),
  ],
}

const originals = (values: Record<string, Value>): OriginalValue[] =>
  Object.entries(values).map(([column, value]) => ({ column, value }))

const toDefault: NewValue = { kind: "default" }
const newValue = (to: Value | NewValue): NewValue =>
  to === null || typeof to === "string" ? { kind: "value", value: to } : to

let lastId = 0
const nextId = () => `c${++lastId}`

function insert(relation: RelationRef, values: Record<string, Value | NewValue>): Change {
  const assignments = Object.entries(values).map(([column, to]) => ({ column, to: newValue(to) }))
  return { kind: "insert", id: nextId(), relation, values: assignments }
}

function update(
  relation: RelationRef,
  key: Record<string, Value>,
  edits: Record<string, [from: Value, to: Value | NewValue]>,
): Change {
  const cells = Object.entries(edits).map(
    ([column, [from, to]]): CellEdit => ({ column, from, to: newValue(to) }),
  )
  return { kind: "update", id: nextId(), relation, key: originals(key), edits: cells }
}

function remove(
  relation: RelationRef,
  key: Record<string, Value>,
  original: Record<string, Value> = {},
): Change {
  return {
    kind: "delete",
    id: nextId(),
    relation,
    key: originals(key),
    original: originals(original),
  }
}

/** The only statement that a queue gives. */
function single(changes: readonly Change[], catalog = shop) {
  const { statements, warnings } = buildChangeSet(changes, catalog)
  assert.deepEqual(warnings, [])
  assert.equal(statements.length, 1)
  return statements[0] as (typeof statements)[number]
}

/** The changes behind each statement, in the order the statements run. */
const order = (changes: readonly Change[], catalog = shop) =>
  buildChangeSet(changes, catalog).statements.flatMap(({ changeIds }) => changeIds)

const ids = (...changes: Change[]) => changes.map(({ id }) => id)

describe("statements", () => {
  test("an insert writes its values and leaves the others to the server", () => {
    const change = insert(at("orders"), {
      customer_id: "17",
      status: "it's new",
      total: toDefault,
    })
    const { kind, changeIds, sql, params, display } = single([change])
    assert.equal(kind, "insert")
    assert.deepEqual(changeIds, [change.id])
    assert.equal(
      sql,
      "INSERT INTO public.orders (customer_id, status, total)\nVALUES ($1, $2, DEFAULT)\nRETURNING *",
    )
    assert.deepEqual(params, ["17", "it's new"])
    assert.equal(
      display,
      "INSERT INTO public.orders (customer_id, status, total)\nVALUES (17, 'it''s new', DEFAULT)\nRETURNING *",
    )
  })

  test("an insert without values takes every default", () => {
    const { sql, params, display } = single([insert(at("orders"), {})])
    assert.equal(sql, "INSERT INTO public.orders DEFAULT VALUES\nRETURNING *")
    assert.deepEqual(params, [])
    assert.equal(display, sql)
  })

  test("an update matches the key and the original values", () => {
    const change = update(
      at("orders"),
      { id: "1042" },
      { status: ["paid", "refunded"], total: ["9.90", toDefault] },
    )
    const { sql, params, paramColumns, display, key, original } = single([change])
    assert.deepEqual(paramColumns, ["status", "id", "status", "total"])
    assert.equal(
      sql,
      `UPDATE public.orders
SET status = $1,
    total = DEFAULT
WHERE id = $2
  AND status IS NOT DISTINCT FROM $3
  AND total IS NOT DISTINCT FROM $4
RETURNING *`,
    )
    assert.deepEqual(params, ["refunded", "1042", "paid", "9.90"])
    assert.equal(
      display,
      `UPDATE public.orders
SET status = 'refunded',
    total = DEFAULT
WHERE id = 1042
  AND status IS NOT DISTINCT FROM 'paid'
  AND total IS NOT DISTINCT FROM 9.90
RETURNING *`,
    )
    assert.deepEqual(key, originals({ id: "1042" }))
    assert.deepEqual(original, originals({ status: "paid", total: "9.90" }))
  })

  test("an update of the key finds the row by its former value", () => {
    const { display, original } = single([update(at("orders"), { id: "1" }, { id: ["1", "2"] })])
    assert.equal(display, "UPDATE public.orders\nSET id = 2\nWHERE id = 1\nRETURNING *")
    assert.deepEqual(original, [])
  })

  test("a delete matches the key and every value that was read", () => {
    const change = remove(at("orders"), { id: "7" }, { id: "7", status: "paid", total: null })
    const { sql, params, display } = single([change])
    assert.equal(
      sql,
      `DELETE FROM public.orders
WHERE id = $1
  AND status IS NOT DISTINCT FROM $2
  AND total IS NOT DISTINCT FROM $3`,
    )
    assert.deepEqual(params, ["7", "paid", null])
    assert.equal(
      display,
      `DELETE FROM public.orders
WHERE id = 7
  AND status IS NOT DISTINCT FROM 'paid'
  AND total IS NOT DISTINCT FROM NULL`,
    )
  })

  test("NULL is written and matched like any value", () => {
    const { params, display } = single([
      update(at("orders"), { id: "1" }, { status: [null, ""], total: ["0", null] }),
    ])
    assert.deepEqual(params, ["", null, "1", null, "0"])
    assert.equal(
      display,
      `UPDATE public.orders
SET status = '',
    total = NULL
WHERE id = 1
  AND status IS NOT DISTINCT FROM NULL
  AND total IS NOT DISTINCT FROM 0
RETURNING *`,
    )
  })

  test("a composite key matches all its columns", () => {
    const key = { order_id: "5", line_number: "2" }
    assert.equal(
      single([remove(at("order_lines"), key)]).display,
      "DELETE FROM public.order_lines\nWHERE order_id = 5\n  AND line_number = 2",
    )
    assert.equal(
      single([update(at("order_lines"), key, { quantity: ["1", "3"] })]).display,
      `UPDATE public.order_lines
SET quantity = 3
WHERE order_id = 5
  AND line_number = 2
  AND quantity IS NOT DISTINCT FROM 1
RETURNING *`,
    )
  })

  test("names that need it are quoted everywhere", () => {
    const odd = at("Odd Names", "My Schema")
    assert.equal(
      single([update(odd, { Id: "1" }, { 'say "hi"': ["a", "b"] })]).sql,
      `UPDATE "My Schema"."Odd Names"
SET "say ""hi""" = $1
WHERE "Id" = $2
  AND "say ""hi""" IS NOT DISTINCT FROM $3
RETURNING *`,
    )
    assert.equal(
      single([insert(odd, { order: "x" })]).sql,
      `INSERT INTO "My Schema"."Odd Names" ("order")\nVALUES ($1)\nRETURNING *`,
    )
    assert.equal(
      single([remove(odd, { Id: "1" }, { order: "x" })]).sql,
      `DELETE FROM "My Schema"."Odd Names"\nWHERE "Id" = $1\n  AND "order" IS NOT DISTINCT FROM $2`,
    )
  })

  test("types without a usable equality are compared as text", () => {
    const { sql } = single([
      update(at("samples"), { id: "1" }, { doc: ["{}", "[]"], area: ["(1,1),(0,0)", null] }),
    ])
    assert.match(sql, /SET doc = \$1,\n {4}area = \$2\n/)
    assert.match(sql, /doc::text IS NOT DISTINCT FROM \$4\n/)
    assert.match(sql, /area::text IS NOT DISTINCT FROM \$5\n/)
  })

  test("a change without a key is refused, since it could touch other rows", () => {
    const refused = (error: unknown) =>
      error instanceof RefusedError && /public\.orders has no primary key/.test(error.message)
    const edits = { status: ["a", "b"] } as Record<string, [Value, Value]>
    assert.throws(() => buildChangeSet([update(at("orders"), {}, edits)], shop), refused)
    assert.throws(() => buildChangeSet([remove(at("orders"), {})], shop), refused)
  })

  test("an update without edits and an empty queue give no statement", () => {
    const nothing = { statements: [], warnings: [] }
    assert.deepEqual(buildChangeSet([], shop), nothing)
    assert.deepEqual(buildChangeSet([update(at("orders"), { id: "1" }, {})], shop), nothing)
  })
})

describe("literals", () => {
  const cases: [column: string, relation: string, value: Value, literal: string][] = [
    ["vip", "customers", "t", "true"],
    ["vip", "customers", "f", "false"],
    ["vip", "customers", "yes", "'yes'"],
    ["id", "customers", "-9223372036854775808", "-9223372036854775808"],
    ["id", "customers", "1.5", "'1.5'"],
    ["id", "customers", "1e3", "'1e3'"],
    ["id", "customers", "1; DROP TABLE orders", "'1; DROP TABLE orders'"],
    ["total", "orders", "-0.10", "-0.10"],
    ["total", "orders", "NaN", "'NaN'"],
    ["ratio", "samples", "0.1", "'0.1'"],
    ["name", "customers", "42", "'42'"],
    ["name", "customers", "NULL", "'NULL'"],
    ["name", "customers", "$1", "'$1'"],
    ["name", "customers", "a\\'b", "E'a\\\\''b'"],
    ["unknown", "customers", "42", "'42'"],
  ]
  for (const [column, relation, value, literal] of cases) {
    test(`${relation}.${column}: ${value}`, () => {
      const { display, params } = single([insert(at(relation), { [column]: value })])
      assert.ok(display.includes(`VALUES (${literal})`), display)
      assert.deepEqual(params, [value])
    })
  }
})

test("the shown text is the sent text with its parameters written in place", () => {
  const { statements } = buildChangeSet(
    [
      insert(at("customers"), { id: "1", name: "$2 it's\\", vip: "t" }),
      insert(at("orders"), { id: "3", customer_id: null, total: toDefault }),
      update(at("orders"), { id: "1" }, { status: ["$1", "$3"], total: [null, "1.50"] }),
      update(at("samples"), { id: "1" }, { doc: ["{}", '{"a": "$1"}'], ratio: ["0.1", "0.2"] }),
      remove(at("order_lines"), { order_id: "5", line_number: "2" }, { quantity: "4" }),
    ],
    shop,
  )
  assert.equal(statements.length, 5)
  for (const { sql, params, display } of statements) {
    let used = 0
    // Every literal is one of the forms that mean the same value.
    let rest = display
    for (const piece of sql.split(/(\$\d+)/)) {
      if (!piece.startsWith("$")) {
        assert.ok(rest.startsWith(piece), `${rest}\ndoes not start with\n${piece}`)
        rest = rest.slice(piece.length)
        continue
      }
      assert.equal(piece, `$${++used}`)
      const value = params[used - 1] as Value
      const word = value === "t" ? "true" : value === "f" ? "false" : value
      const forms = value === null ? ["NULL"] : [quoteLiteral(value), word as string]
      const form = forms.find((one) => rest.startsWith(one))
      assert.ok(form !== undefined, `${rest}\ndoes not start with ${value}`)
      rest = rest.slice(form.length)
    }
    assert.equal(rest, "")
    assert.equal(used, params.length)
  }
})

describe("comparison", () => {
  test("asks for each original value whether the row still has it", () => {
    const statement = single([
      remove(at("samples"), { id: "7" }, { ratio: "0.1", doc: "{}", area: null }),
    ])
    assert.deepEqual(buildComparison(statement, shop), {
      sql: `SELECT ratio IS NOT DISTINCT FROM $1, doc::text IS NOT DISTINCT FROM $2, area::text IS NOT DISTINCT FROM $3 FROM public.samples
WHERE id = $4`,
      params: ["0.1", "{}", null, "7"],
    })
  })

  test("only looks for the row when there is nothing to compare", () => {
    const statement = single([remove(at("Odd Names", "My Schema"), { Id: "1" })])
    assert.deepEqual(buildComparison(statement, shop), {
      sql: 'SELECT  FROM "My Schema"."Odd Names"\nWHERE "Id" = $1',
      params: ["1"],
    })
  })
})

describe("merging", () => {
  test("edits of one row become one update, from the first original to the last value", () => {
    const first = update(at("orders"), { id: "1" }, { status: [null, "paid"] })
    const other = update(at("orders"), { id: "2" }, { status: ["paid", "shipped"] })
    const second = update(at("orders"), { id: "1" }, { total: ["1", "2"] })
    const third = update(at("orders"), { id: "1" }, { status: ["paid", "shipped"] })
    const { statements } = buildChangeSet([first, other, second, third], shop)
    assert.deepEqual(
      statements.map(({ changeIds }) => changeIds),
      [ids(first, second, third), ids(other)],
    )
    assert.equal(
      statements[0]?.display,
      `UPDATE public.orders
SET status = 'shipped',
    total = 2
WHERE id = 1
  AND status IS NOT DISTINCT FROM NULL
  AND total IS NOT DISTINCT FROM 1
RETURNING *`,
    )
  })

  test("the order of the key columns does not matter, the table does", () => {
    const edits = { quantity: ["1", "2"] } as Record<string, [Value, Value]>
    const a = update(at("order_lines"), { order_id: "1", line_number: "2" }, edits)
    const b = update(at("order_lines"), { line_number: "2", order_id: "1" }, edits)
    const swapped = update(at("order_lines"), { order_id: "2", line_number: "1" }, edits)
    const elsewhere = update(at("order_lines", "old"), { order_id: "1", line_number: "2" }, edits)
    const { statements } = buildChangeSet([a, b, swapped, elsewhere], shop)
    assert.deepEqual(
      statements.map(({ changeIds }) => changeIds),
      [ids(a, b), ids(swapped), ids(elsewhere)],
    )
  })

  test("deleting an edited row only deletes it, as it was read", () => {
    const edit = update(at("orders"), { id: "1" }, { status: ["paid", "shipped"] })
    const drop = remove(at("orders"), { id: "1" }, { total: "5" })
    const { kind, changeIds, display } = single([edit, drop])
    assert.equal(kind, "delete")
    assert.deepEqual(changeIds, ids(edit, drop))
    assert.equal(
      display,
      `DELETE FROM public.orders
WHERE id = 1
  AND status IS NOT DISTINCT FROM 'paid'
  AND total IS NOT DISTINCT FROM 5`,
    )
  })

  test("the values of a row without a key are still compared after an edit or a deletion", () => {
    const read = originals({ status: "paid", total: "5" })
    const numbered = (edits: Record<string, [Value, Value]>): Change => {
      const change = update(at("orders"), { number: "1" }, edits)
      return change.kind === "update" ? { ...change, original: read } : change
    }
    const first = numbered({ status: ["paid", "shipped"] })
    const second = numbered({ status: ["shipped", "refunded"] })
    const drop = remove(at("orders"), { number: "1" }, { total: "6" })
    const expected = `WHERE number = '1'
  AND status IS NOT DISTINCT FROM 'paid'
  AND total IS NOT DISTINCT FROM 5`
    assert.equal(
      single([first, second]).display,
      `UPDATE public.orders\nSET status = 'refunded'\n${expected}\nRETURNING *`,
    )
    // What was read first counts.
    assert.equal(single([first, drop]).display, `DELETE FROM public.orders\n${expected}`)
  })

  test("two inserts are never merged", () => {
    const rows = [insert(at("orders"), { total: "1" }), insert(at("orders"), { total: "1" })]
    assert.deepEqual(order(rows), ids(...rows))
  })
})

describe("order", () => {
  test("parents are inserted before their children", () => {
    const returned = insert(at("returns"), { order_id: "1" })
    const line = insert(at("order_lines"), { order_id: "1" })
    const sale = insert(at("orders"), { id: "1", customer_id: "1" })
    const customer = insert(at("customers"), { id: "1" })
    assert.deepEqual(order([returned, line, sale, customer]), ids(customer, sale, line, returned))
  })

  test("children are deleted before their parents", () => {
    const customer = remove(at("customers"), { id: "1" })
    const sale = remove(at("orders"), { id: "1" })
    const line = remove(at("order_lines"), { order_id: "1", line_number: "1" })
    assert.deepEqual(order([customer, sale, line]), ids(line, sale, customer))
  })

  test("tables between two others count even without changes of their own", () => {
    const customer = remove(at("customers"), { id: "1" })
    const returned = remove(at("returns"), { id: "1" })
    assert.deepEqual(order([customer, returned]), ids(returned, customer))
  })

  test("a row can move to a new parent, and leave one that goes away", () => {
    const customer = remove(at("customers"), { id: "1" })
    const move = update(at("orders"), { id: "1" }, { customer_id: ["1", "2"] })
    const replacement = insert(at("customers"), { id: "2" })
    assert.deepEqual(order([customer, move, replacement]), ids(replacement, move, customer))
  })

  test("the queue decides when no foreign key does", () => {
    const edit = update(at("orders"), { id: "1" }, { status: ["a", "b"] })
    const drop = remove(at("samples"), { id: "1" })
    const again = insert(at("samples"), { id: "1" })
    const customer = insert(at("customers"), { id: "1" })
    assert.deepEqual(order([edit, drop, again, customer]), ids(edit, drop, again, customer))
  })

  test("only the changes that need it move", () => {
    const sample = insert(at("samples"), { id: "1" })
    const sale = insert(at("orders"), { id: "1" })
    const other = insert(at("samples"), { id: "2" })
    const customer = insert(at("customers"), { id: "1" })
    assert.deepEqual(order([sample, sale, other, customer]), ids(sample, other, customer, sale))
  })
})

describe("cycles of foreign keys", () => {
  const cyclic: ChangeCatalog = {
    relations: [],
    foreignKeys: [
      reference("teams", "leader_id", "people"),
      reference("people", "team_id", "teams"),
      reference("badges", "person_id", "people"),
      reference("folders", "parent_id", "folders"),
    ],
  }

  test("keep the order of the queue, with a warning", () => {
    for (const make of [
      (name: string) => insert(at(name), { id: "1" }),
      (name: string) => remove(at(name), { id: "1" }),
    ]) {
      const changes = [make("teams"), make("people")]
      for (const queue of [changes, changes.toReversed()]) {
        const { statements, warnings } = buildChangeSet(queue, cyclic)
        assert.deepEqual(
          statements.flatMap(({ changeIds }) => changeIds),
          ids(...queue),
        )
        assert.deepEqual(warnings, [
          "Foreign keys form a cycle (public.people, public.teams), so these changes run in the " +
            "order they were queued. If the server refuses them, apply them in several steps.",
        ])
      }
    }
  })

  test("do not disturb the tables around them", () => {
    const badge = insert(at("badges"), { person_id: "1" })
    const team = insert(at("teams"), { id: "1" })
    const person = insert(at("people"), { id: "1" })
    const { statements, warnings } = buildChangeSet([badge, team, person], cyclic)
    assert.deepEqual(
      statements.flatMap(({ changeIds }) => changeIds),
      ids(team, person, badge),
    )
    assert.equal(warnings.length, 1)
  })

  test("a table that refers to itself is one", () => {
    const rows = [insert(at("folders"), { id: "2" }), insert(at("folders"), { id: "1" })]
    const { warnings } = buildChangeSet(rows, cyclic)
    assert.deepEqual(order(rows, cyclic), ids(...rows))
    assert.equal(warnings.length, 1)
    assert.match(warnings[0] as string, /\(public\.folders\)/)
  })

  test("give no warning when they do not matter", () => {
    const changes = [
      insert(at("folders"), { id: "1" }),
      update(at("people"), { id: "1" }, { name: ["a", "b"] }),
      update(at("teams"), { id: "1" }, { name: ["a", "b"] }),
      insert(at("teams"), { id: "2" }),
    ]
    assert.deepEqual(buildChangeSet(changes, cyclic).warnings, [])
    assert.deepEqual(order(changes, cyclic), ids(...changes))
  })
})
