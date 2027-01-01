import assert from "node:assert/strict"
import { test } from "node:test"
import type { SourceColumn } from "./database-file.ts"
import { Numbers } from "./numbers.ts"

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
  assert.deepEqual(
    numbers.types.map(({ oid, name }) => [oid, name]),
    [
      [integer, "INTEGER"],
      [text, "varchar(20)"],
    ],
  )
})

test("a field says where its values come from, and 0 when they are computed", () => {
  const numbers = new Numbers()
  const column: SourceColumn = {
    name: "n",
    schema: "main",
    table: "t",
    column: "name",
    type: "TEXT",
  }
  const table = numbers.table("main", "t")
  assert.deepEqual(numbers.field(column), {
    name: "n",
    typeOid: numbers.type("TEXT"),
    typeModifier: -1,
    tableOid: table,
    columnNumber: numbers.column(table, "name"),
  })
  const computed = { ...column, schema: null, table: null, column: null, type: null }
  assert.deepEqual(numbers.field(computed), {
    name: "n",
    typeOid: 0,
    typeModifier: -1,
    tableOid: 0,
    columnNumber: 0,
  })
})
