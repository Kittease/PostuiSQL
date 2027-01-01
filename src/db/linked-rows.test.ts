import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { columnField, computedField } from "../core/fakes/database.ts"
import type { CatalogSnapshot, Field } from "../core/index.ts"
import { postgresqlDialect } from "../engines/postgresql/dialect.ts"
import { linkedRowsSql, linksFrom, linksTo } from "../engines/postgresql/linked-rows.ts"
import {
  type ResultShape,
  rowNumberIn,
  linkedRowsSql as sharedLinkedRowsSql,
} from "./linked-rows.ts"
import { catalogOf } from "./testing.ts"

const catalog = catalogOf({ a: "id x y", b: "p q", c: "id", "Odd Name": "id" }, [
  "a.y,x > b.p,q",
  "a.x > c.id",
  "a.x > Odd Name.id",
  "c.id > c.id",
])

/** The columns of a result, such as `a.id`. A name without a table is computed. */
function resultOf(sql: string, names: string, snapshot: CatalogSnapshot = catalog): ResultShape {
  const fields = names.split(" ").map((name): Field => {
    const [table, column] = name.split(".")
    const relation = snapshot.relations.find((one) => one.name === table)
    const found = relation?.columns.find((one) => one.name === column)
    return relation === undefined || found === undefined
      ? computedField(name)
      : columnField(relation, found)
  })
  return { fields, sql, catalog: snapshot }
}

const whole = resultOf("select * from a", "a.id a.x a.y")

describe("linksFrom", () => {
  test("gives the keys of the column alone first, then those of several columns", () => {
    const links = linksFrom(whole, 1)
    assert.deepEqual(
      links.map(({ relation }) => relation.name),
      ["c", "Odd Name", "b"],
    )
    assert.deepEqual(links[2]?.pairs, [
      { column: "p", from: "y", field: 2, typeOid: 20 },
      { column: "q", from: "x", field: 1, typeOid: 20 },
    ])
    assert.deepEqual(links[2]?.columns, ["y", "x"])
  })

  test("gives nothing for a column without a foreign key, and for a computed one", () => {
    assert.deepEqual(linksFrom(whole, 0), [])
    assert.deepEqual(linksFrom(resultOf("select 1", "one"), 0), [])
    assert.deepEqual(linksFrom(whole, 9), [])
  })

  test("needs every column of the key", () => {
    const [, , link] = linksFrom(resultOf("select x from a", "a.x"), 0)
    assert.deepEqual(link?.pairs, [])
    assert.match(link?.problem ?? "", /^a\.y is not in these rows\./)
  })

  test("does not guess which row a table joined to itself has", () => {
    const joined = resultOf("select * from a join a as other on true", "a.x a.y a.x a.y")
    const [single, , several] = linksFrom(joined, 2)
    // The cell itself has the value.
    assert.equal(single?.problem, null)
    assert.equal(single?.pairs[0]?.field, 2)
    assert.match(several?.problem ?? "", /reads a more than once/)
  })
})

describe("linksTo", () => {
  test("gives the keys that point to the table of the column", () => {
    const result = linksTo(resultOf("select * from b", "b.p b.q"), 1)
    assert.equal(result?.relation.name, "b")
    assert.deepEqual(result?.links[0]?.pairs, [
      { column: "y", from: "p", field: 0, typeOid: 20 },
      { column: "x", from: "q", field: 1, typeOid: 20 },
    ])
  })

  test("includes the table itself", () => {
    const result = linksTo(resultOf("select * from c", "c.id"), 0)
    assert.deepEqual(
      result?.links.map(({ relation }) => relation.name),
      ["a", "c"],
    )
  })

  test("takes the only table of the rows from a computed column", () => {
    const one = resultOf("select id, 1 from c", "c.id one")
    assert.equal(linksTo(one, 1)?.relation.name, "c")
    const two = resultOf("select 1, c.id, b.p from c, b", "one c.id b.p")
    assert.equal(linksTo(two, 0), null)
    assert.equal(linksTo(two, 1)?.relation.name, "c")
  })

  test("wants the cursor on the key when the table is joined to itself", () => {
    const joined = resultOf("select * from c, c as d", "c.id one c.id")
    assert.equal(linksTo(joined, 2)?.links[0]?.pairs[0]?.field, 2)
    assert.match(linksTo(joined, 1)?.links[0]?.problem ?? "", /Go to its column id/)
  })
})

describe("linkedRowsSql", () => {
  test("compares every column of the key, with quoted names", () => {
    const [one, odd, several] = linksFrom(whole, 1)
    assert.ok(one !== undefined && odd !== undefined && several !== undefined)
    assert.equal(linkedRowsSql(one, ["17"]), "SELECT * FROM public.c\nWHERE id = 17")
    assert.equal(linkedRowsSql(odd, ["17"]), 'SELECT * FROM public."Odd Name"\nWHERE id = 17')
    assert.equal(
      linkedRowsSql(several, ["-2", "it's"]),
      "SELECT * FROM public.b\nWHERE p = -2\n  AND q = 'it''s'",
    )
  })

  test("reads the number of the rows first, for a table that is only changed with it", () => {
    const [one] = linksFrom(whole, 1)
    assert.ok(one !== undefined)
    const c = { schema: "public", name: "c" }
    assert.equal(rowNumberIn(catalog, c), null)
    assert.equal(rowNumberIn(null, c), null)
    const relations = catalog.relations.map((relation) =>
      relation.name === "c"
        ? { ...relation, rowNumber: { name: "row number", number: -1 } }
        : relation,
    )
    const number = rowNumberIn({ ...catalog, relations }, c)
    assert.equal(
      sharedLinkedRowsSql(one, ["17"], postgresqlDialect, number),
      'SELECT "row number", * FROM public.c\nWHERE id = 17',
    )
  })
})
