import assert from "node:assert/strict"
import { test } from "node:test"
import type { SourceColumn } from "./database-file.ts"
import { Numbers, rowid } from "./numbers.ts"
import { affinityOf, affinityOfName, typeNumbers } from "./values.ts"

test("a name keeps its number, whatever the case of its letters from A to Z", () => {
  const numbers = new Numbers()
  const users = numbers.table("main", "Users")
  assert.equal(numbers.table("MAIN", "users"), users)
  assert.notEqual(numbers.table("temp", "users"), users)
  assert.notEqual(numbers.table("main", "É"), numbers.table("main", "é"))
  assert.notEqual(numbers.table("a", "b c"), numbers.table("a b", "c"))

  const id = numbers.column(users, "id")
  assert.equal(numbers.column(users, "ID"), id)
  assert.notEqual(numbers.column(numbers.table("main", "orders"), "id"), id)
})

test("the types are those that the columns declare, and 0 is no type", () => {
  const numbers = new Numbers()
  assert.deepEqual([numbers.type(null), numbers.type("")], [0, 0])
  const integer = numbers.type("INTEGER")
  const text = numbers.type("varchar(20)")
  assert.equal(numbers.type("integer"), integer)
  assert.equal(integer, typeNumbers.integer)
  // Those that every connection knows are not listed again.
  assert.deepEqual(
    numbers.types.map(({ oid, name }) => [oid, name]),
    [[text, "varchar(20)"]],
  )
  const declared = ["Varchar(20)", "VARCHAR(21)", "uuid", "date", "decimal(3,1)", "POINT"]
  const given = declared.map((name) => numbers.type(name))
  assert.equal(given[0], text)
  assert.equal(new Set(given).size, declared.length)
  assert.deepEqual(given.map(affinityOf), declared.map(affinityOfName))
})

test("a field says where its values come from, and 0 when they are computed", () => {
  const numbers = new Numbers()
  const column: SourceColumn = {
    name: "n",
    schema: "main",
    table: "t",
    column: "name",
    type: "TEXT",
    held: 0,
  }
  const table = numbers.table("main", "t")
  assert.deepEqual(numbers.field(column), {
    name: "n",
    typeOid: numbers.type("TEXT"),
    typeModifier: -1,
    tableOid: table,
    columnNumber: numbers.column(table, "name"),
  })
  // The number of a row, which is in no column.
  assert.equal(numbers.field({ ...column, column: null }).columnNumber, rowid.number)
  const computed = { ...column, schema: null, table: null, column: null, type: null }
  assert.deepEqual(numbers.field(computed), {
    name: "n",
    typeOid: 0,
    typeModifier: -1,
    tableOid: 0,
    columnNumber: 0,
  })
})
