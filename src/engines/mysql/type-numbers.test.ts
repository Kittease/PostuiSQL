// The numbers of the types of MySQL and MariaDB, from the text that their catalogs have.
import assert from "node:assert/strict"
import { test } from "node:test"
import {
  booleanType,
  bytesType,
  classOf,
  declaredType,
  numericType,
  type TypeClass,
  typeCode,
  typeNumberOf,
  unsignedType,
  uuidType,
  zerofillType,
} from "./type-numbers.ts"

test("the type of a column has the same number, whichever server wrote it", () => {
  const types: [declaration: string, number: number | null][] = [
    ["int", typeCode.long],
    ["int(11)", typeCode.long],
    ["INTEGER", typeCode.long],
    ["bigint unsigned", unsignedType(typeCode.longLong)],
    ["bigint(20) unsigned", unsignedType(typeCode.longLong)],
    ["int(5) unsigned zerofill", zerofillType(typeCode.long)],
    ["tinyint(1)", booleanType],
    ["tinyint(4)", typeCode.tiny],
    ["tinyint(1) unsigned", unsignedType(typeCode.tiny)],
    ["decimal(10,2)", typeCode.decimal],
    ["double precision", typeCode.double],
    ["varchar(20)", typeCode.varString],
    ["character varying(20)", typeCode.varString],
    ["longtext", typeCode.blob],
    ["varbinary(20)", bytesType(typeCode.varString)],
    ["mediumblob", bytesType(typeCode.blob)],
    ["point", bytesType(typeCode.geometry)],
    ["vector(3)", bytesType(typeCode.vector)],
    ["uuid", uuidType],
    ["json", typeCode.json],
    ["nope", null],
    ["", null],
  ]
  for (const [declaration, number] of types) {
    assert.equal(typeNumberOf(declaration), number, declaration)
  }
})

test("an ENUM and a SET have a number for their labels", () => {
  const size = typeNumberOf("enum('small','it''s, (big)','a\\\\b')") ?? 0
  assert.deepEqual(declaredType(size), {
    kind: "enum",
    labels: ["small", "it's, (big)", "a\\b"],
  })
  assert.equal(typeNumberOf("ENUM('small', 'it''s, (big)', 'a\\\\b')"), size)
  const tags = typeNumberOf("set('a','b')") ?? 0
  assert.deepEqual(declaredType(tags), { kind: "set", labels: ["a", "b"] })
  assert.notEqual(typeNumberOf("enum('a','b')"), tags)
  assert.deepEqual([classOf(size), classOf(tags)], ["enum", "set"])
  for (const other of [0, typeCode.enum, 0xffff, 0xffffff]) {
    assert.equal(declaredType(other), null)
  }
})

test("a number says how its values are written", () => {
  const classes: [number: number, expected: TypeClass][] = [
    [booleanType, "boolean"],
    [typeCode.tiny, "integer"],
    [numericType(typeCode.longLong, true, false), "integer"],
    [numericType(typeCode.float, true, true), "float"],
    [numericType(typeCode.decimal, false, false), "decimal"],
    [typeCode.double, "double"],
    [typeCode.bit, "bit"],
    [typeCode.date, "date"],
    [typeCode.varString, "text"],
    [bytesType(typeCode.varString), "bytes"],
    [bytesType(typeCode.geometry), "bytes"],
    [bytesType(typeCode.vector), "vector"],
    [typeCode.json, "json"],
    [uuidType, "address"],
    [0, "text"],
  ]
  for (const [number, expected] of classes) {
    assert.equal(classOf(number), expected, String(number))
  }
  // A date has no sign to lose, whatever the flags of its column.
  assert.equal(numericType(typeCode.year, true, true), typeCode.year)
})
