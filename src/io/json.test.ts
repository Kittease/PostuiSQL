import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { type Column, jsonLinesWriter, jsonWriter } from "../engines/postgresql/exports.ts"
import { writeAll } from "./rows.ts"

/** The JSON text of one value. */
function jsonOf(value: string | null, typeOid: number, elementOid?: number): string {
  const column: Column = { name: "v", typeOid, ...(elementOid && { elementOid }) }
  const text = writeAll(jsonLinesWriter([column]), [[value]])
  JSON.parse(text)
  return text.slice('{"v":'.length, -"}\n".length)
}

describe("layout", () => {
  const columns = [
    { name: "id", typeOid: 23 },
    { name: 'the "name"', typeOid: 25 },
  ]
  const rows = [
    ["1", "Zoë\n🐘"],
    ["2", null],
  ]

  test("an array holds one object per line", () => {
    assert.equal(
      writeAll(jsonWriter(columns), rows),
      '[{"id":1,"the \\"name\\"":"Zoë\\n🐘"},\n{"id":2,"the \\"name\\"":null}]\n',
    )
    assert.equal(writeAll(jsonWriter(columns.slice(0, 1)), [["1"]]), '[{"id":1}]\n')
    assert.equal(writeAll(jsonWriter(columns), []), "[]\n")
  })

  test("JSON Lines holds one object per line and nothing else", () => {
    assert.equal(
      writeAll(jsonLinesWriter(columns), rows),
      '{"id":1,"the \\"name\\"":"Zoë\\n🐘"}\n{"id":2,"the \\"name\\"":null}\n',
    )
    assert.equal(writeAll(jsonLinesWriter(columns), []), "")
  })

  test("columns that share a name all keep their value", () => {
    const same = ["id", "id", "id_2", "id"].map((name) => ({ name, typeOid: 23 }))
    assert.equal(
      writeAll(jsonLinesWriter(same), [["1", "2", "3", "4"]]),
      '{"id":1,"id_3":2,"id_2":3,"id_4":4}\n',
    )
  })
})

describe("values", () => {
  test("numbers keep every digit", () => {
    assert.equal(jsonOf("9223372036854775807", 20), "9223372036854775807")
    assert.equal(
      jsonOf("12345678901234567890.123456789000", 1700),
      "12345678901234567890.123456789000",
    )
    assert.equal(jsonOf("1.5e-07", 701), "1.5e-07")
  })

  test("numbers that JSON does not have are strings", () => {
    assert.equal(jsonOf("NaN", 1700), '"NaN"')
    assert.equal(jsonOf("-Infinity", 701), '"-Infinity"')
  })

  test("booleans and NULL", () => {
    assert.equal(jsonOf("t", 16), "true")
    assert.equal(jsonOf("f", 16), "false")
    assert.equal(jsonOf(null, 16), "null")
  })

  test("a small number that a server has in a boolean is a number", () => {
    assert.equal(jsonOf("5", 16), "5")
    assert.equal(jsonOf("nope", 16), "false")
  })

  test("JSON is embedded as it is, on one line", () => {
    assert.equal(
      jsonOf('{"n": 12345678901234567890,\n "s": "a\\nb"}', 114),
      '{"n": 12345678901234567890,  "s": "a\\nb"}',
    )
    assert.equal(jsonOf("null", 3802), "null")
  })

  test("other types are strings", () => {
    assert.equal(jsonOf("42", 25), '"42"')
    assert.equal(jsonOf("\\x00ff", 17), '"\\\\x00ff"')
    assert.equal(jsonOf("2026-12-30 12:00:00+00", 1184), '"2026-12-30 12:00:00+00"')
    assert.equal(jsonOf("shipped", 99_999), '"shipped"')
  })

  test("arrays become JSON arrays of their element type", () => {
    assert.equal(jsonOf("{}", 1009), "[]")
    assert.equal(jsonOf("{1,NULL,3}", 1007), "[1,null,3]")
    assert.equal(jsonOf("{t,f}", 1000), "[true,false]")
    assert.equal(
      jsonOf('{a,"NULL","b, c","say \\"hi\\"","C:\\\\x","","{}"}', 1009),
      '["a","NULL","b, c","say \\"hi\\"","C:\\\\x","","{}"]',
    )
    assert.equal(jsonOf("{{1,2},{3,4}}", 1007), "[[1,2],[3,4]]")
    assert.equal(jsonOf("[0:1]={5,6}", 1007), "[5,6]")
    assert.equal(jsonOf('{"{\\"a\\": 1}"}', 3807), '[{"a": 1}]')
  })

  test("an array of a catalog type needs its element type", () => {
    assert.equal(jsonOf("{new,paid}", 99_998, 99_999), '["new","paid"]')
    assert.equal(jsonOf("{new,paid}", 99_998), '"{new,paid}"')
  })
})
