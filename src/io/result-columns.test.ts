import assert from "node:assert/strict"
import { test } from "node:test"
import { computedField } from "../core/fakes/index.ts"
import type { TypeDefinition } from "../core/type-definition.ts"
import { resultColumns } from "../engines/postgresql/exports.ts"

const types: readonly TypeDefinition[] = [
  { kind: "enum", oid: 100, name: "status", arrayOid: 101, labels: ["new"] },
  { kind: "domain", oid: 110, name: "amount", arrayOid: 111, baseOid: 120 },
  { kind: "domain", oid: 120, name: "positive", arrayOid: 0, baseOid: 23 },
  { kind: "other", oid: 130, name: "address", arrayOid: 131 },
  { kind: "other", oid: 140, name: "area", arrayOid: 141, delimiter: ";" },
]

function elementsOf(typeOid: number): number | undefined {
  return resultColumns([computedField("a", typeOid)], types)[0]?.elementOid
}

test("an array of a type of the database has the type of its elements", () => {
  assert.equal(elementsOf(101), 100)
  assert.equal(elementsOf(131), 130)
  // A domain is written as the type under it.
  assert.equal(elementsOf(111), 23)
})

test("other columns have their name and type alone", () => {
  // 141 is not separated by commas, and a type without an array has 0 in its place.
  assert.deepEqual(
    resultColumns(
      [23, 100, 141, 0].map((typeOid) => computedField(`t${typeOid}`, typeOid)),
      types,
    ),
    [23, 100, 141, 0].map((typeOid) => ({ name: `t${typeOid}`, typeOid })),
  )
})
