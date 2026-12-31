import assert from "node:assert/strict"
import { describe, test } from "node:test"
import {
  bindNamedParameters,
  namedParameters,
  positionBeforeBinding,
} from "../engines/postgresql/sql.ts"
import { messageBeforeBinding } from "./parameters.ts"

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

describe("positionBeforeBinding", () => {
  /** Finds `word` in what is sent, as the server would, and tells what is there in the original. */
  function foundAt(sql: string, word: string): string {
    const { sql: sent } = bindNamedParameters(sql)
    const position = [...sent.slice(0, sent.indexOf(word))].length + 1
    return [...sql].slice(positionBeforeBinding(sql, position) - 1).join("")
  }

  for (const [name, sql, word, rest] of [
    ["without parameters", "SELECT nope", "nope", "nope"],
    ["before a name", "SELECT nope, :id", "nope", "nope, :id"],
    ["after names", "SELECT :customer, :id, :id, nope", "nope", "nope"],
    ["on a name", "SELECT :customer + 1", "$1", ":customer + 1"],
    ["on a name after a word", "SELECT 1 LIMIT:n", "$1", ":n"],
    ["after characters of two units", "SELECT '🐘🐘', :id, nope", "nope", "nope"],
  ] as const) {
    test(name, () => assert.equal(foundAt(sql, word), rest))
  }

  test("at the end of the text", () => {
    const sql = "SELECT :customer +"
    const { length } = bindNamedParameters(sql).sql
    assert.equal(positionBeforeBinding(sql, length + 1), sql.length + 1)
  })
})

describe("messageBeforeBinding", () => {
  const bound = { names: ["since", "status"], positional: 1 }
  for (const [message, expected] of [
    ['$2: "x" is not a valid date.', ':since: "x" is not a valid date.'],
    [
      "could not determine data type of parameter $3",
      "could not determine data type of parameter :status",
    ],
    ['syntax error at or near "$2"', 'syntax error at or near ":since"'],
    [
      "could not determine data type of parameter $1",
      "could not determine data type of parameter $1",
    ],
    ["there is no parameter $4", "there is no parameter $4"],
    [
      'invalid input value for enum order_status: "$2"',
      'invalid input value for enum order_status: "$2"',
    ],
  ] as const) {
    test(message, () => assert.equal(messageBeforeBinding(message, bound), expected))
  }
})
