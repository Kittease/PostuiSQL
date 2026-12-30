import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { Highlighter } from "./highlight.ts"

/** The coloured parts of each line, as `syntax:text`. */
function highlighted(sql: string, highlighter = new Highlighter()): string[][] {
  const lines = sql.split("\n")
  return lines.map((text, line) =>
    highlighter
      .spans(lines, line)
      .map(({ start, end, syntax }) => `${syntax}:${text.slice(start, end)}`),
  )
}

describe("the colours of a line", () => {
  for (const [sql, expected] of [
    ["SELECT 1", ["keyword:SELECT", "number:1"]],
    ["select 'a' -- b", ["keyword:select", "string:'a'", "comment:-- b"]],
    ["sum(x) + total", ["function:sum"]],
    ['"Odd"(x)', ['function:"Odd"']],
    ["orders (id)", []],
    ["= :since AND $1", ["parameter::since", "keyword:AND", "parameter:$1"]],
    ["a::int", []],
    ["", []],
  ] as const) {
    test(sql === "" ? "(empty)" : sql, () => {
      assert.deepEqual(highlighted(sql), [expected])
    })
  }
})

test("a string and a comment go on over several lines, empty ones included", () => {
  assert.deepEqual(highlighted("SELECT 'a\n\nb', /* c\nd */ 1"), [
    ["keyword:SELECT", "string:'a"],
    [],
    ["string:b'", "comment:/* c"],
    ["comment:d */", "number:1"],
  ])
})

test("an unterminated string takes the rest", () => {
  assert.deepEqual(highlighted("'a\nSELECT"), [["string:'a"], ["string:SELECT"]])
})

test("another text replaces the colours of the one before", () => {
  const highlighter = new Highlighter()
  assert.deepEqual(highlighted("SELECT", highlighter), [["keyword:SELECT"]])
  assert.deepEqual(highlighted("'SELECT'", highlighter), [["string:'SELECT'"]])
})

test("a line that does not exist has no colours", () => {
  assert.deepEqual(new Highlighter().spans(["SELECT"], 3), [])
})
