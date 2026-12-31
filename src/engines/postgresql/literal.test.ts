// What the uses of a literal do not have in common. Each is tested whole with what writes it.
import assert from "node:assert/strict"
import { test } from "node:test"
import type { Value } from "../../core/index.ts"
import { literal } from "./literal.ts"

const cases: [
  name: string,
  value: Value,
  typeOid: number,
  condition: string,
  change: string,
  exported: string,
][] = [
  ["NULL", null, 23, "NULL", "NULL", "NULL"],
  ["an integer", "42", 23, "42", "42", "42"],
  ["an integer with zeros before it", "007", 23, "007", "007", "'007'"],
  ["a real", "0.1", 700, "'0.1'", "'0.1'", "0.1"],
  ["a double precision", "0.1", 701, "0.1", "'0.1'", "0.1"],
  ["a numeric with an exponent", "1e3", 1700, "1e3", "'1e3'", "1e3"],
  ["a negative zero", "-0", 701, "-0", "'-0'", "'-0'"],
  ["a boolean", "t", 16, "true", "true", "true"],
  ["a boolean typed as a word", "false", 16, "false", "'false'", "false"],
  ["a number in a text", "42", 25, "'42'", "'42'", "'42'"],
  ["a type that is not known", "a\\b", 0, "E'a\\\\b'", "E'a\\\\b'", "E'a\\\\b'"],
]

for (const [name, value, typeOid, condition, change, exported] of cases) {
  test(`${name}, in a condition, in a change and in an export`, () => {
    assert.equal(literal(value, typeOid, "condition"), condition)
    assert.equal(literal(value, typeOid, "change"), change)
    assert.equal(literal(value, typeOid, "export"), exported)
  })
}
