import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { bindNamedParameters, namedParameters } from "./parameters.ts"

describe("bindNamedParameters", () => {
  const cases: [name: string, sql: string, bound: string, names: string[], positional?: number][] =
    [
      ["no parameter", "SELECT 1;", "SELECT 1;", []],
      ["in order of appearance", "SELECT :b, :a", "SELECT $1, $2", ["b", "a"]],
      ["a repeated name", "SELECT :a, :b, :a", "SELECT $1, $2, $1", ["a", "b"]],
      ["a name that starts another", "SELECT :a, :ab", "SELECT $1, $2", ["a", "ab"]],
      ["case matters", "SELECT :a, :A", "SELECT $1, $2", ["a", "A"]],
      ["a cast", "SELECT a::int, :a::date", "SELECT a::int, $1::date", ["a"]],
      ["strings", "SELECT ':a', E'\\':a', $$:a$$, :b", "SELECT ':a', E'\\':a', $$:a$$, $1", ["b"]],
      ["a quoted name", 'SELECT ":a", :b', 'SELECT ":a", $1', ["b"]],
      ["comments", "SELECT :b -- :a\n/* :a */", "SELECT $1 -- :a\n/* :a */", ["b"]],
      ["a named argument", "SELECT f(a := :a)", "SELECT f(a := $1)", ["a"]],
      ["an array slice", "SELECT a[1:2], a[1: n]", "SELECT a[1:2], a[1: n]", []],
      ["right after a word", "SELECT 1 LIMIT:n", "SELECT 1 LIMIT $1", ["n"]],
      ["right after another", "SELECT :a:b", "SELECT $1 $2", ["a", "b"]],
      ["numbers already there", "SELECT $2, :a, $1", "SELECT $2, $3, $1", ["a"], 2],
      ["a number in a string", "SELECT '$2', :a", "SELECT '$2', $1", ["a"]],
    ]
  for (const [name, sql, bound, names, positional = 0] of cases) {
    test(name, () => {
      assert.deepEqual(bindNamedParameters(sql), { sql: bound, names, positional })
    })
  }

  test("more than nine names", () => {
    const names = Array.from({ length: 12 }, (_, index) => `p${index}`)
    const { sql } = bindNamedParameters(names.map((name) => `:${name}`).join(","))
    assert.equal(sql, "$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12")
  })
})

test("namedParameters lists each name once, in order of appearance", () => {
  assert.deepEqual(namedParameters("SELECT :b, ':c', :a, :b"), ["b", "a"])
})
