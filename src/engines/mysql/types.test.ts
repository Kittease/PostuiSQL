// What a user can type for each type of MySQL and MariaDB, and what the interface knows of it.
import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { type Field, InvalidValueError } from "../../core/index.ts"
import { mariadbTypes } from "../mariadb/types.ts"
import { typeNumberOf } from "./type-numbers.ts"
import { mysqlTypes } from "./types.ts"

const mysql = mysqlTypes()
const mariadb = mariadbTypes()

const hex = "a0eebc999c0b4ef8bb6d6bb9bd380a11"
const uuid = "a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11"

const accepted: [type: string, input: string, value: string][] = [
  ["tinyint", " +007 ", "7"],
  ["tinyint", "-128", "-128"],
  ["tinyint unsigned", "255", "255"],
  ["int", "-0", "0"],
  ["bigint", "-9223372036854775808", "-9223372036854775808"],
  ["bigint unsigned", "18446744073709551615", "18446744073709551615"],
  ["tinyint(1)", "true", "t"],
  ["tinyint(1)", "No", "f"],
  ["tinyint(1)", "1", "t"],
  ["tinyint(1)", "0", "f"],
  ["tinyint(1)", "5", "5"],
  ["decimal(65,30)", "0012.500", "12.500"],
  ["decimal(65,30)", "-.5", "-0.5"],
  ["decimal(65,30)", "99999999999999999999.1", "99999999999999999999.1"],
  ["float", "0.1", "0.1"],
  ["float", "1e-3", "1e-3"],
  ["float", "3.4028235e38", "3.4028234663852886e+38"],
  ["double", "1E300", "1e300"],
  ["double unsigned", "-0", "0"],
  ["year", "2026", "2026"],
  ["year", "0000", "0000"],
  ["bit(8)", "0b101", "101"],
  ["bit(8)", "b'101'", "101"],
  ["varbinary(8)", "\\x00 FF", "\\x00ff"],
  ["blob", "", "\\x"],
  ["point", "\\x00", "\\x00"],
  ["date", "2026-1-2", "2026-01-02"],
  ["date", "2024-02-29", "2024-02-29"],
  ["date", "0000-00-00", "0000-00-00"],
  ["date", "2026-02-00", "2026-02-00"],
  ["time", "-838:59:59", "-838:59:59"],
  ["time", "9:05", "09:05:00"],
  ["time", "10:20:30.5", "10:20:30.5"],
  ["datetime", "2026-12-31", "2026-12-31 00:00:00"],
  ["datetime", "2026-12-31T10:20", "2026-12-31 10:20:00"],
  ["datetime", "NOW", "now"],
  ["timestamp", "2026-12-31 10:20:30.123456", "2026-12-31 10:20:30.123456"],
  ["json", ' {"a": 1}', ' {"a": 1}'],
  ["enum('Small','big')", "small", "Small"],
  ["enum('a','A')", "A", "A"],
  ["set('a','b','c')", "c, a,a", "a,c"],
  ["set('a','b','c')", "", ""],
  ["varchar(20)", " a ", " a "],
  ["uuid", hex.toUpperCase(), uuid],
  ["inet6", "::1", "::1"],
]

const refused: [type: string, input: string, message: RegExp][] = [
  ["tinyint", "128", /^"128" is out of range for tinyint\. It goes from -128 to 127\.$/],
  ["tinyint unsigned", "-1", /tinyint unsigned\. It goes from 0 to 255/],
  ["bigint", "9223372036854775808", /out of range/],
  ["int", "1.5", /^"1\.5" is not a valid int\. Write a whole number, such as 42\.$/],
  ["int", "", /whole number/],
  ["tinyint(1)", "maybe", /Write true or false, or a number from -128 to 127/],
  ["tinyint(1)", "128", /true or false/],
  ["decimal(5,2)", "1,5", /Write a number, such as 12\.5/],
  ["decimal(5,2)", ".", /Write a number/],
  ["decimal(5,2) unsigned", "-1", /starts from 0/],
  ["float", "1e39", /closer to zero/],
  ["float", "1e-50", /further from zero/],
  ["double", "NaN", /Write a number/],
  ["double", "1e309", /closer to zero/],
  ["year", "0", /1901 to 2155, or 0000/],
  ["year", "26", /1901 to 2155/],
  ["bit(8)", "102", /zeros and ones/],
  ["blob", "deadbeef", /\\x00ff/],
  ["blob", "\\x0", /two hexadecimal digits/],
  ["date", "31/12/2026", /2026-12-30/],
  ["date", "26-12-31", /2026-12-30/],
  ["date", "2026-02-29", /2026-12-30/],
  ["date", "2026-13-01", /2026-12-30/],
  ["time", "839:00", /838:59:59/],
  ["time", "10", /13:45/],
  ["datetime", "2026-12-31 24:00", /2026-12-30 13:45:30/],
  ["timestamp", "2026-12-31 10:20:30+02:00", /no time zone.*Remove "\+02:00"\.$/],
  ["json", "{a: 1}", /double quotes/],
  ["enum('a','b')", "c", /^"c" is not a valid enum\. Choose one of: a, b\.$/],
  ["set('a','b')", "a,c", /Separate labels with commas, among: a, b\.$/],
  ["uuid", "a0ee", /32 hexadecimal digits/],
]

function numberOf(type: string): number {
  const number = typeNumberOf(type)
  assert.ok(number !== null, type)
  return number
}

describe("a typed value", () => {
  for (const [type, input, value] of accepted) {
    test(`${JSON.stringify(input)} is right for ${type}`, () => {
      const codec = mariadb.codec(numberOf(type))
      assert.equal(codec.encode(input), value)
      // What is sent can be typed again as it is shown.
      assert.equal(codec.encode(value), value)
    })
  }
  for (const [type, input, message] of refused) {
    test(`${JSON.stringify(input)} is refused for ${type}`, () => {
      assert.throws(
        () => mariadb.codec(numberOf(type)).encode(input),
        (error) => error instanceof InvalidValueError && message.test(error.message),
      )
    })
  }
  test("is shown on one line in a message, and cut when it is long", () => {
    assert.throws(
      () => mysql.codec(numberOf("int")).encode(`a\n${"b".repeat(100)}`),
      (error) => error instanceof InvalidValueError && /^"a\\nb{38}…" is not/.test(error.message),
    )
  })
})

test("a value of the server is read by its kind", () => {
  const decode = (type: string, text: string) => mysql.codec(numberOf(type)).decode(text)
  assert.deepEqual(decode("tinyint(1)", "t"), { kind: "boolean", value: true })
  assert.deepEqual(decode("tinyint(1)", "f"), { kind: "boolean", value: false })
  assert.deepEqual(decode("tinyint(1)", "5"), { kind: "unknown", text: "5" })
  assert.deepEqual(decode("blob", "\\x00ff"), { kind: "bytea", hex: "00ff", size: 2 })
  assert.deepEqual(decode("int", "42"), { kind: "number", text: "42" })
  assert.deepEqual(decode("json", "[1]"), { kind: "json", text: "[1]" })
  assert.deepEqual(mysql.codec(6).decode("a"), { kind: "unknown", text: "a" })
  assert.equal(mysql.codec(6).encode("a"), "a")
})

test("a type is found by its name, in the server that has it", () => {
  assert.equal(mysql.oid("text"), numberOf("text"))
  assert.equal(mysql.oid("uuid"), null)
  assert.equal(mariadb.oid("uuid"), numberOf("uuid"))
  assert.equal(mysql.oid("timestamptz"), null)
})

test("the operators are those that the servers have for the type", () => {
  const types = ["int", "varchar(5)", "blob", "json", "tinyint(1)", "enum('a')", "set('a')", "date"]
  for (const type of types) {
    const operators = mysql.operators(numberOf(type))
    assert.ok(!operators.includes("ILIKE"), type)
    assert.ok(operators.includes("=") && operators.includes("IS NULL"), type)
  }
  assert.ok(mysql.operators(numberOf("varchar(5)")).includes("LIKE"))
  assert.ok(!mysql.operators(numberOf("int")).includes("LIKE"))
  assert.ok(!mysql.operators(numberOf("json")).includes("<"))
  assert.deepEqual(mysql.operators(numberOf("vector(3)")), ["IS NULL", "IS NOT NULL"])
  assert.equal(mysql.isOrdered(numberOf("json")), false)
  assert.equal(mariadb.isOrdered(numberOf("json")), true)
  assert.equal(mysql.isOrdered(numberOf("int")), true)
})

test("the labels are those of an ENUM, which holds one of them", () => {
  assert.deepEqual(mysql.labels(numberOf("enum('b','a')")), ["b", "a"])
  assert.equal(mysql.labels(numberOf("set('b','a')")), null)
  assert.equal(mysql.labels(numberOf("int")), null)
})

test("a value that cannot be written back as it was read is locked, and says why", () => {
  const text = /^its text has the character \uFFFD.* Write an UPDATE or a DELETE to change it$/
  for (const type of ["varchar(5)", "char(5)", "longtext", "enum('a')", "set('a')"]) {
    assert.match(mysql.lockOf(numberOf(type), "a\uFFFD") ?? "", text, type)
    assert.match(mariadb.lockOf(numberOf(type), "a\uFFFD") ?? "", text, type)
  }
  // MariaDB keeps JSON as a text. MySQL checks it, so that the character is the real one.
  const json = numberOf("json")
  assert.match(mariadb.lockOf(json, '"\uFFFD"') ?? "", text)
  assert.equal(mysql.lockOf(json, '"\uFFFD"'), null)
  const binary = '{"a": "base64:type15:AAE="}'
  assert.match(mysql.lockOf(json, binary) ?? "", /^its JSON holds binary data/)
  assert.equal(mariadb.lockOf(json, binary), null)
  const free: [type: string, value: string][] = [
    ["varchar(5)", "a?"],
    ["text", '"base64:type15:AAE="'],
    ["blob", "\\xeda080"],
    ["date", "0000-00-00"],
    ["enum('a')", ""],
    ["json", '{"a": "base64"}'],
    ["float", "0.1"],
  ]
  for (const [type, value] of free) {
    assert.equal(mysql.lockOf(numberOf(type), value), null, type)
  }
})

test("the output is that of the files that are written", () => {
  const outputs: [type: string, output: string][] = [
    ["int", "whole-number"],
    ["decimal(5,2)", "number"],
    ["float", "number"],
    ["tinyint(1)", "boolean"],
    ["json", "json"],
    ["bit(1)", "text"],
    ["date", "text"],
  ]
  for (const [type, output] of outputs) {
    assert.equal(mysql.output(numberOf(type)), output, type)
  }
  assert.equal(mysql.elementOid(numberOf("json")), null)
})

test("the name of a type has its length", () => {
  const names: [type: string, modifier: number, name: string][] = [
    ["int", -1, "int"],
    ["bigint unsigned", -1, "bigint unsigned"],
    ["decimal(10,2)", 1002, "decimal(10,2)"],
    ["decimal(10,2) unsigned", 1002, "decimal(10,2) unsigned"],
    ["varchar(20)", 20, "varchar(20)"],
    ["binary(16)", 16, "binary(16)"],
    ["bit(3)", 3, "bit(3)"],
    ["datetime(6)", 6, "datetime(6)"],
    ["tinytext", 255, "tinytext"],
    ["text", 65535, "text"],
    ["mediumtext", 16_777_215, "mediumtext"],
    ["longblob", 4_294_967_295, "longblob"],
    ["enum('a')", -1, "enum"],
  ]
  for (const [type, typeModifier, name] of names) {
    const field: Field = {
      name: "a",
      typeOid: numberOf(type),
      typeModifier,
      tableOid: 0,
      columnNumber: 0,
    }
    assert.equal(mysql.nameOf(field), name)
  }
})
