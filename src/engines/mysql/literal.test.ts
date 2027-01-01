// How MySQL and MariaDB write values and names.
import assert from "node:assert/strict"
import { describe, test } from "node:test"
import type { Value } from "../../core/index.ts"
import { mariadbDialect } from "../mariadb/dialect.ts"
import { mysqlDialect } from "./dialect.ts"
import { booleanType, bytesType } from "./type-numbers.ts"

const cases: [
  name: string,
  value: Value,
  typeOid: number,
  condition: string,
  change: string,
  exported: string,
][] = [
  ["NULL", null, 3, "NULL", "NULL", "NULL"],
  ["an integer", "42", 3, "42", "42", "42"],
  ["a number in an integer column", "1.5", 3, "1.5", "'1.5'", "1.5"],
  ["a decimal", "-1.50", 246, "-1.50", "-1.50", "-1.50"],
  ["a double", "0.1", 5, "0.1", "'0.1'", "0.1"],
  ["a negative zero", "-0", 5, "-0", "'-0'", "'-0'"],
  ["no number at all", "1 or 1", 3, "'1 or 1'", "'1 or 1'", "'1 or 1'"],
  ["a boolean", "t", booleanType, "true", "true", "true"],
  ["a boolean with another number", "5", booleanType, "5", "5", "5"],
  // The server compares a FLOAT as a DOUBLE: only the exact value finds it.
  ["a float", "0.1", 4, "0.10000000149011612", "'0.1'", "0.1"],
  [
    "the largest float",
    "3.4028235e+38",
    4,
    "3.4028234663852886e+38",
    "'3.4028234663852886e+38'",
    "3.4028234663852886e+38",
  ],
  ["a float that is exact", "1.5", 4, "1.5", "'1.5'", "1.5"],
  ["a TINYINT", "1", 1, "1", "1", "1"],
  ["a bit string", "101", 16, "b'101'", "b'101'", "b'101'"],
  ["bytes", "\\x4142", bytesType(252), "X'4142'", "X'4142'", "X'4142'"],
  ["no bytes", "\\x", bytesType(253), "X''", "X''", "X''"],
  ["bytes typed as a text", "ab", bytesType(253), "'ab'", "'ab'", "'ab'"],
  ["a number in a text", "42", 253, "'42'", "'42'", "'42'"],
  ["a type that is not known", "42", 0, "'42'", "'42'", "'42'"],
  ["quotes", "a'b\"c", 253, "'a''b\"c'", "'a''b\"c'", "'a''b\"c'"],
  ["a backslash", "a\\", 253, "'a\\\\'", "'a\\\\'", "'a\\\\'"],
  ["a backslash and a quote", "\\'", 253, "'\\\\'''", "'\\\\'''", "'\\\\'''"],
  ["a null character", "a\0", 253, "'a\\0'", "'a\\0'", "'a\\0'"],
]

for (const [name, value, typeOid, condition, change, exported] of cases) {
  test(`${name}, in a condition, in a change and in an export`, () => {
    for (const { literal } of [mysqlDialect, mariadbDialect]) {
      assert.equal(literal(value, typeOid, "condition"), condition)
      assert.equal(literal(value, typeOid, "change"), change)
      assert.equal(literal(value, typeOid, "export"), exported)
    }
  })
}

test("only MySQL compares JSON with JSON", () => {
  const value = '{"a": 1}'
  assert.equal(mysqlDialect.literal(value, 245, "condition"), `CAST('${value}' AS JSON)`)
  assert.equal(mysqlDialect.literal(value, 245, "change"), `'${value}'`)
  assert.equal(mariadbDialect.literal(value, 245, "condition"), `'${value}'`)
})

describe("a name", () => {
  const names: [name: string, mysql: string, mariadb: string][] = [
    ["orders", "orders", "orders"],
    ["Orders", "Orders", "Orders"],
    ["order", "`order`", "`order`"],
    ["ORDER", "`ORDER`", "`ORDER`"],
    ["1a", "`1a`", "`1a`"],
    ["a b", "`a b`", "`a b`"],
    ["été", "`été`", "`été`"],
    ["a$", "`a$`", "`a$`"],
    ["a`b", "`a``b`", "`a``b`"],
    ["", "``", "``"],
    ["int", "`int`", "`int`"],
    // Words that the formatter would write in upper case.
    ["begin", "`begin`", "`begin`"],
    // Words that only one of them reserves.
    ["lateral", "`lateral`", "lateral"],
    ["current_role", "current_role", "`current_role`"],
  ]
  for (const [name, mysql, mariadb] of names) {
    test(`${JSON.stringify(name)} has quotes when it needs them`, () => {
      assert.equal(mysqlDialect.quoteIdentifier(name), mysql)
      assert.equal(mariadbDialect.quoteIdentifier(name), mariadb)
    })
  }

  test("has the database of its relation", () => {
    const relation = { schema: "my shop", name: "orders" }
    assert.equal(mysqlDialect.relationName(relation), "`my shop`.orders")
  })

  test("keeps its case", () => {
    assert.equal(mysqlDialect.foldIdentifier("Orders"), "Orders")
  })
})

test("the databases of the server itself", () => {
  const found = ["mysql", "sys", "information_schema", "INFORMATION_SCHEMA", "performance_schema"]
  for (const { isSystemSchema } of [mysqlDialect, mariadbDialect]) {
    assert.ok(found.every((schema) => isSystemSchema(schema)))
    assert.ok(!isSystemSchema("shop"))
  }
})
