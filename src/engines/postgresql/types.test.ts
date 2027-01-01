import assert from "node:assert/strict"
import { test } from "node:test"
import { computedField, fakeColumn } from "../../core/fakes/index.ts"
import type { Field, TypeDefinition } from "../../core/index.ts"
import { createTypeRegistry } from "./types.ts"

const definitions: readonly TypeDefinition[] = [
  { kind: "enum", oid: 90_001, name: "mood", arrayOid: 90_002, labels: ["good", "bad"] },
  { kind: "domain", oid: 90_003, name: "my_mood", arrayOid: 90_004, baseOid: 90_001 },
  { kind: "other", oid: 90_005, name: "public.citext", arrayOid: 90_006 },
  { kind: "enum", oid: 90_007, name: "nothing", arrayOid: 0, labels: [] },
  { kind: "domain", oid: 90_008, name: "score", arrayOid: 90_009, baseOid: 90_010 },
  { kind: "domain", oid: 90_010, name: "whole", arrayOid: 0, baseOid: 23 },
  { kind: "other", oid: 90_011, name: "area", arrayOid: 90_012, delimiter: ";" },
]
const types = createTypeRegistry(definitions)

/** The number of a type by its name. */
function numberOf(name: string): number {
  const oid = types.oid(name)
  assert.ok(oid !== null, name)
  return oid
}

test("only the types without an order of their values have none", () => {
  const unordered = "json xml jsonpath point path box polygon circle".split(" ")
  for (const name of unordered.flatMap((one) => [one, `${one}[]`])) {
    assert.equal(types.isOrdered(numberOf(name)), false, name)
    assert.deepEqual(types.operators(numberOf(name)), ["IS NULL", "IS NOT NULL"], name)
  }
  for (const name of ["jsonb", "integer", "text", "text[]", "boolean", "uuid", "inet", "mood"]) {
    assert.equal(types.isOrdered(numberOf(name)), true, name)
  }
  assert.equal(types.isOrdered(99_999), true, "The server decides for a type that is not known.")
})

test("only text can be compared with a pattern", () => {
  for (const name of ["text", "varchar", "char", "name", '"char"', "public.citext"]) {
    assert.ok(types.operators(numberOf(name)).includes("ILIKE"), name)
  }
  for (const name of ["integer", "text[]", "mood", "uuid", "jsonb", "date"]) {
    assert.ok(!types.operators(numberOf(name)).includes("LIKE"), name)
  }
})

test("an enum has its labels in their order, and no other type has any", () => {
  assert.deepEqual(types.labels(numberOf("mood")), ["good", "bad"])
  assert.deepEqual(types.labels(numberOf("nothing")), [])
  for (const name of ["my_mood", "mood[]", "public.citext", "text"]) {
    assert.equal(types.labels(numberOf(name)), null, name)
  }
})

test("a type says what its values become outside of the grid", () => {
  for (const [output, names] of [
    ["boolean", ["boolean"]],
    ["whole-number", ["smallint", "integer", "bigint"]],
    ["number", ["real", "double precision", "numeric"]],
    ["json", ["json", "jsonb"]],
    ["text", ["text", "oid", "money", "date", "mood", "integer[]", "public.citext"]],
  ] as const) {
    for (const name of names) {
      assert.equal(types.output(numberOf(name)), output, name)
    }
  }
  assert.equal(types.output(0), "text")
})

test("an array has the type of its elements", () => {
  for (const name of ["integer", "text", "jsonb", "timestamptz", "boolean"]) {
    assert.equal(types.elementOid(numberOf(`${name}[]`)), numberOf(name), name)
    assert.equal(types.elementOid(numberOf(name)), null, name)
  }
})

test("an array of a type of the database has the type under its elements", () => {
  for (const [name, element] of [
    ["mood[]", "mood"],
    ["my_mood[]", "mood"],
    ["score[]", "integer"],
    ["public.citext[]", "public.citext"],
  ] as const) {
    assert.equal(types.elementOid(numberOf(name)), numberOf(element), name)
  }
  // The writers read the elements between commas only, and 0 is no array type.
  assert.equal(types.elementOid(numberOf("area[]")), null)
  assert.equal(types.elementOid(0), null)
})

test("the name of the type of a field has its size, inside the brackets of an array", () => {
  const numeric = (typeOid: number): Field => ({
    name: "a",
    typeOid,
    typeModifier: 655_366,
    tableOid: 0,
    columnNumber: 0,
  })
  assert.equal(types.nameOf(numeric(1700)), "numeric(10,2)")
  assert.equal(types.nameOf(numeric(1231)), "numeric(10,2)[]")
  assert.equal(types.nameOf(computedField("a", 90_002)), "mood[]")
  assert.equal(types.nameOf(computedField("a", 99_999)), "type 99999")
})

test("text and varchar hold names, and the other texts are used when there are none", () => {
  const use = (typeOid: number, typeName = "") =>
    types.textUse({ number: 1, ...fakeColumn("a", "text"), typeOid, typeName })
  for (const name of ["text", "varchar"]) {
    assert.equal(use(numberOf(name)), "plain", name)
  }
  for (const name of ["char", "public.citext"]) {
    assert.equal(use(numberOf(name)), "special", name)
  }
  // Installed after the connection opened, so that its type is not known.
  assert.equal(use(99_999, "citext"), "special")
  for (const name of ["integer", "jsonb", "text[]", "mood", "name"]) {
    assert.equal(use(numberOf(name)), null, name)
  }
})
