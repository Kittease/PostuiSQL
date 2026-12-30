import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { JsonLines } from "./json.ts"
import { type LineReader, TextLines, type Tone } from "./lines.ts"

/** The lines of a reader as text, with their indentation. */
function linesOf(reader: LineReader): string[] {
  const lines: string[] = []
  for (let line = reader.next(); line !== null; line = reader.next()) {
    lines.push(" ".repeat(line.indent) + line.spans.map(({ text }) => text).join(""))
  }
  assert.equal(reader.next(), null, "Nothing comes after the end")
  return lines
}

const json = (text: string) => linesOf(new JsonLines(text))

describe("text", () => {
  for (const [name, text, expected] of [
    ["one line", "hello", ["hello"]],
    ["each kind of line end", "a\nb\r\nc", ["a", "b", "c"]],
    ["empty lines, the last one included", "\n\na\n", ["", "", "a", ""]],
    ["tabs", "a\tb", ["a    b"]],
    ["other control characters", "a\rb\x1b[2J\u202e\r", ["a\\rb\\x1b[2J\\u202e\\r"]],
    ["wide characters", "漢字 e\u0301", ["漢字 e\u0301"]],
  ] as const) {
    test(name, () => assert.deepEqual(linesOf(new TextLines(text)), expected))
  }
})

describe("JSON", () => {
  test("is written as JSON.stringify indents it", () => {
    for (const value of [
      { a: 1, b: [true, false, null], c: { d: { e: [] }, f: {} }, "g h": "i, {j}: [k]" },
      [[1, [2, [3]]], {}, [], [{}], [[]]],
      { quote: 'a "b" \\', slashes: "\\\\", "key\\": "\\", "": "" },
      "alone",
      12.5,
      null,
      [],
      {},
    ]) {
      const expected = JSON.stringify(value, null, 2).split("\n")
      assert.deepEqual(json(JSON.stringify(value)), expected)
      assert.deepEqual(json(JSON.stringify(value, null, "\t ")), expected)
    }
  })

  test("keeps the digits, the order, repeated keys and escapes as they are", () => {
    assert.deepEqual(json('{"b":12345678901234567890.10, "a" :1E400,"a":"\\u00e9\\n"}'), [
      "{",
      '  "b": 12345678901234567890.10,',
      '  "a": 1E400,',
      '  "a": "\\u00e9\\n"',
      "}",
    ])
  })

  test("shows characters that would change the line as escapes", () => {
    assert.deepEqual(json('["\u202e"]'), ["[", '  "\\u202e"', "]"])
  })

  test("gives a colour to each kind of part", () => {
    const reader = new JsonLines('{"k":"s","n":-1,"w":true}')
    const tones: (readonly [string, Tone])[] = []
    for (let line = reader.next(); line !== null; line = reader.next()) {
      tones.push(...line.spans.map(({ text, tone }) => [text, tone] as const))
    }
    assert.deepEqual(tones, [
      ["{", "faded"],
      ['"k"', "key"],
      [": ", "faded"],
      ['"s"', "string"],
      [",", "faded"],
      ['"n"', "key"],
      [": ", "faded"],
      ["-1", "number"],
      [",", "faded"],
      ['"w"', "key"],
      [": ", "faded"],
      ["true", "word"],
      ["}", "faded"],
    ])
  })

  test("reads text that is not JSON to its end, and loses nothing but spaces", () => {
    for (const text of ['{"a', '"\\', "]]}", ",,", '{"a":', "::1", '{"a":}', "not json", "[1 2]"]) {
      assert.equal(json(text).join("").replaceAll(" ", ""), text.replaceAll(" ", ""), text)
    }
    assert.deepEqual(json("  "), [])
  })
})
