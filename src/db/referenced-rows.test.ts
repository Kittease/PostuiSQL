// What does not need a server. The rest is in `referenced-rows.int.test.ts`.
import assert from "node:assert/strict"
import { test } from "node:test"
import { fakeColumn } from "../core/fakes/index.ts"
import type { CatalogSnapshot, TypeDefinition } from "../core/index.ts"
import { referencedRowsSql } from "../engines/postgresql/referenced-rows.ts"
import { referenceOf } from "./referenced-rows.ts"
import { catalogOf } from "./testing.ts"

const from = { schema: "public", name: "a" }

/** A catalog where `a.x` points to a table with columns of these types after its key. */
function withTarget(...types: readonly string[]): CatalogSnapshot {
  const snapshot = catalogOf({ a: "id x", b: "id" }, ["a.x > b.id"])
  const relations = snapshot.relations.map((relation) =>
    relation.name !== "b"
      ? relation
      : {
          ...relation,
          columns: [
            ...relation.columns,
            ...types.map((type, index) => ({
              number: index + 2,
              ...fakeColumn(`c${index}`, type),
            })),
          ],
        },
  )
  return { ...snapshot, relations }
}

test("a column without a foreign key points to nothing", () => {
  const snapshot = catalogOf({ a: "id x", b: "id" }, ["b.id > a.id"])
  assert.equal(referenceOf(from, "x", snapshot, []), null)
  assert.equal(referenceOf(from, "id", snapshot, []), null)
})

test("a key of one column goes before one of several, whose columns are matched in order", () => {
  const both = catalogOf({ a: "id x y", b: "p q", c: "id" }, ["a.y,x > b.p,q", "a.x > c.id"])
  assert.deepEqual(referenceOf(from, "x", both, []), {
    relation: { schema: "public", name: "c" },
    key: "id",
    label: null,
  })
  assert.equal(referenceOf(from, "y", both, [])?.key, "p")
  const one = catalogOf({ a: "id x y", b: "p q" }, ["a.y,x > b.p,q"])
  assert.equal(referenceOf(from, "x", one, [])?.key, "q")
})

test("the label is the first column of plain text, or else of another type of text", () => {
  const labelFor = (...types: readonly string[]) =>
    referenceOf(from, "x", withTarget(...types), [])?.label
  assert.equal(labelFor("integer", "citext", "text", "text"), "c2")
  assert.equal(labelFor("integer", "character(2)", "citext"), "c1")
  assert.equal(labelFor("integer", "jsonb", "text[]"), null)
})

test("a domain on text is a text too", () => {
  const types: readonly TypeDefinition[] = [
    { kind: "domain", oid: 16400, name: "short_name", arrayOid: 0, baseOid: 99_999 },
    { kind: "domain", oid: 99_999, name: "long_name", arrayOid: 0, baseOid: 25 },
  ]
  const snapshot = withTarget("integer", "order_status")
  assert.equal(referenceOf(from, "x", snapshot, [])?.label, null)
  assert.equal(referenceOf(from, "x", snapshot, types)?.label, "c1")
})

test("without a label, only the key is searched", () => {
  const relation = { schema: "public", name: "b" }
  assert.doesNotMatch(referencedRowsSql({ relation, key: "id", label: null }), /\$2| OR /)
  assert.match(referencedRowsSql({ relation, key: "id", label: "c" }), /OR r\.c::text ILIKE \$2/)
})
