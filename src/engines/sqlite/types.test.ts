// What the interface learns of the types of SQLite, checked with what SQLite does where it can tell.
// It also runs as a native executable: see test/engines/sqlite/native.test.ts.
import assert from "node:assert/strict"
import { test } from "node:test"
import { same, withFile } from "../../../test/helpers/sqlite.ts"
import type { Column } from "../../core/catalog.ts"
import { InvalidValueError } from "../../core/codec.ts"
import { Numbers } from "./numbers.ts"
import { createTypeRegistry } from "./types.ts"
import { heldOtherwise, typeNumbers } from "./values.ts"

/** Gives the number and the codec of a declared type. */
function typed(declared: string) {
  const numbers = new Numbers()
  const oid = numbers.type(declared)
  const registry = createTypeRegistry(numbers.types)
  return { oid, registry, codec: registry.codec(oid) }
}

/** What the codec makes of a text, or the sentence that refuses it. */
function encoded(declared: string, input: string): string {
  try {
    return typed(declared).codec.encode(input)
  } catch (error) {
    assert.ok(error instanceof InvalidValueError)
    return `! ${error.message}`
  }
}

test("a number is written as SQLite gives it back", async () => {
  const inputs = [
    ...["42", "-7", "007", "+5", " 12 ", "3.0", "3.50", ".5", "5.", "1e3", "1E-3", "-0", "-0.0"],
    ...["9223372036854775807", "-9223372036854775808", "9.5e18", "1e18", "1e21", "123456789.125"],
  ]
  for (const declared of ["INTEGER", "DECIMAL(10,2)", "STRING", "REAL"]) {
    await withFile(`CREATE TABLE t(id INTEGER PRIMARY KEY, v ${declared})`, async (connection) => {
      for (const input of inputs) {
        const { rows } = await connection.execute("INSERT INTO t(v) VALUES (?) RETURNING v", [
          input,
        ])
        // A real column has one zero on the disk.
        const expected = input.startsWith("-0") && declared === "REAL" ? "-0.0" : rows[0]?.[0]
        const given = encoded(declared, input)
        assert.equal(Number(given), Number(expected), `${declared} ${input}`)
        if (!input.startsWith("-0")) {
          assert.equal(given, expected, `${declared} ${input}`)
        }
      }
    })
  }
})

test("what would lose digits, or is no number, is refused", () => {
  const tooLarge =
    '! "9223372036854775808" is out of range for an integer of SQLite, which would round it. It goes from -9223372036854775808 to 9223372036854775807.'
  for (const declared of ["INTEGER", "DECIMAL(20,0)", "STRING"]) {
    assert.equal(encoded(declared, "9223372036854775808"), tooLarge)
  }
  assert.equal(encoded("REAL", "9223372036854775808"), "9223372036854776000.0")
  assert.equal(
    encoded("DOUBLE", "1e999"),
    '! "1e999" is out of range for a number of SQLite. Write a number that is closer to zero.',
  )
  assert.equal(
    encoded("INTEGER", "abc"),
    '! "abc" is not a valid INTEGER. Write a number, such as 42.',
  )
  assert.equal(encoded("REAL", ""), '! "" is not a valid REAL. Write a number, such as 12.5.')
  assert.equal(encoded("NUMERIC", "0x10").charAt(0), "!")
  assert.equal(encoded("REAL", "Infinity").charAt(0), "!")
})

test("a text, bytes, a boolean and JSON", () => {
  for (const text of ["42", " 007 ", "\\x00", "", "é\0"]) {
    assert.equal(encoded("VARCHAR(20)", text), text)
  }
  assert.equal(encoded("BLOB", "\\x00 FF"), "\\x00ff")
  assert.equal(encoded("BLOB", ""), "\\x")
  assert.match(encoded("BLOB", "deadbeef"), /^! "deadbeef" is not a valid BLOB\. Write \\x and two/)
  same(
    ["true", "FALSE", "1", "0", "yes"].map((text) => encoded("BOOLEAN", text).slice(0, 7)),
    ["1", "0", "1", "0", '! "yes"'],
  )
  assert.equal(encoded("JSON", '{"a": 1.0}'), '{"a": 1.0}')
  assert.equal(encoded("JSON", "1.0"), "1")
  assert.match(encoded("JSON", "{a}"), /^! "\{a\}" is not a valid JSON\. Write JSON/)
})

test("without a type, what looks like a number is one", () => {
  same(
    ["42", "1.50", "042", "abc", "\\x00FF", "\\x0", "12e5", "12345678901234567890"].map((text) =>
      encoded("", text),
    ),
    ["42", "1.5", "042", "abc", "\\x00ff", "\\x0", "12e5", "12345678901234567890"],
  )
  same(
    ["2026-12-31", "2026", "0190f5e2-6c3c-7000-8000-0123456789ab"].map((text) =>
      encoded("DATE", text),
    ),
    ["2026-12-31", "2026", "0190f5e2-6c3c-7000-8000-0123456789ab"],
  )
})

test("each value is read by what it is, whatever its column declares", () => {
  const integer = typed("INTEGER").codec
  same(
    ["42", "3.5", "abc", "\\x00ff"].map((text) => integer.decode(text)),
    [
      { kind: "number", text: "42" },
      { kind: "number", text: "3.5" },
      { kind: "unknown", text: "abc" },
      { kind: "bytea", hex: "00ff", size: 2 },
    ],
  )
  same(typed("TEXT").codec.decode("\\x00ff"), { kind: "text", text: "\\x00ff" })
  const { registry, oid } = typed("TEXT")
  same(registry.codec(oid + heldOtherwise).decode("\\x00"), { kind: "bytea", hex: "00", size: 1 })
  same(typed("DATE").codec.decode("1767225600"), { kind: "number", text: "1767225600" })
  same(
    ["INTEGER", "DOUBLE", "MONEY", "BOOLEAN", "TEXT", "BLOB", "JSON", "DATE", "TIMESTAMP", ""].map(
      (declared) => typed(declared).codec.kind,
    ),
    ["number", "number", "number", "number", "text", "bytea", "json", "date", "text", "text"],
  )
})

test("filters, sorts and exports", () => {
  const { registry } = typed("")
  const { any, integer, real, text, blob } = typeNumbers
  for (const oid of [any, integer, real, text, blob]) {
    assert.ok(!registry.operators(oid).includes("ILIKE"))
    assert.equal(registry.operators(oid).includes("LIKE"), oid === text || oid === any)
    assert.ok(registry.isOrdered(oid))
  }
  const json = registry.oid("json") ?? 0
  assert.ok(!registry.operators(json).includes("LIKE"))
  same(
    [any, integer, real, text, blob, any + heldOtherwise, json].map((oid) => registry.output(oid)),
    ["number", "whole-number", "number", "text", "text", "text", "text"],
  )
  same([registry.labels(text), registry.elementOid(text)], [null, null])
})

test("types are found by their names, and named as the table declares them", () => {
  const numbers = new Numbers()
  const code = numbers.type("Varchar(20)")
  const uuid = numbers.type("uuid")
  const registry = createTypeRegistry(numbers.types)
  const nameOf = (typeOid: number) =>
    registry.nameOf({ name: "a", typeOid, typeModifier: -1, tableOid: 0, columnNumber: 0 })
  same(
    [nameOf(code), nameOf(code + heldOtherwise), nameOf(uuid), nameOf(0)],
    [...["Varchar(20)", "Varchar(20)", "uuid", "ANY"]],
  )
  // Met after the registry was made: only its affinity is known.
  assert.equal(nameOf(numbers.type("NVARCHAR(3)")), "TEXT")
  assert.equal(registry.oid("VARCHAR( 20 )"), registry.oid("varchar"))
  assert.equal(registry.oid("UUID"), uuid)
  assert.equal(registry.oid("double  precision"), numbers.type("DOUBLE PRECISION"))
  same([registry.oid("text"), registry.oid("no such type")], [typeNumbers.text, null])
})

test("the columns that names are written in", () => {
  const useOf = (declared: string) => {
    const { oid, registry } = typed(declared)
    const column: Column = {
      number: 1,
      name: "c",
      typeOid: oid,
      typeName: declared,
      nullable: true,
      defaultValue: null,
      identity: null,
      generated: false,
    }
    return registry.textUse(column)
  }
  same(["TEXT", "varchar(80)", "CHAR(36)", "INTEGER", "JSON", ""].map(useOf), [
    ...["plain", "plain", "special", null, null, null],
  ])
})
