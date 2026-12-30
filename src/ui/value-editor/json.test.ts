import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { compactJson, jsonProblem, prettyJson } from "./json.ts"

describe("laying out", () => {
  test("puts one value on each line, and keeps empty brackets together", () => {
    assert.equal(
      prettyJson('{"a": [1, {"b": null}], "c": {}, "d": [ ], "e": "x, {y}: \\"z\\""}'),
      `{
  "a": [
    1,
    {
      "b": null
    }
  ],
  "c": {},
  "d": [],
  "e": "x, {y}: \\"z\\""
}`,
    )
    assert.equal(prettyJson(" 1 "), "1")
  })

  test("only changes the spaces between the parts", () => {
    for (const [text, compact] of [
      ['{ "n": 1.50, "n" :12345678901234567890 }', '{"n":1.50,"n":12345678901234567890}'],
      ['[ "a  b", "\\u00e9\\\\", "漢" ,-0e+1 ]', '["a  b","\\u00e9\\\\","漢",-0e+1]'],
      ["\r\n[\t]\n", "[]"],
      ["true", "true"],
    ] as const) {
      assert.equal(compactJson(text), compact)
      assert.equal(compactJson(prettyJson(text)), compact)
      assert.equal(prettyJson(prettyJson(text)), prettyJson(text))
    }
  })

  test("a value with many levels does not become mostly spaces", () => {
    const text = "[".repeat(20_000) + "]".repeat(20_000)
    assert.equal(jsonProblem(text), null)
    assert.ok(prettyJson(text).length < 85 * 40_000)
  })
})

describe("the first mistake", () => {
  /** The text has a `¦` where the mistake is. */
  const cases: readonly (readonly [string, RegExp])[] = [
    ["¦", /There is no value/],
    ["  \n¦", /There is no value/],
    ['{"a": ¦}', /A value is needed here/],
    ['{"a": ¦, "b": 1}', /A value is needed here/],
    ['{"a" ¦1}', /A colon is needed/],
    ['{"a": 1 ¦"b": 2}', /A comma or } is needed here/],
    ["[1 ¦2]", /A comma or \] is needed here/],
    ["[1, ¦]", /A value is needed here/],
    ["[¦, 1]", /A value is needed here/],
    ['{"a": 1, ¦}', /A name in double quotes/],
    ["{¦a: 1}", /A name in double quotes/],
    ["{¦1: 1}", /A name in double quotes/],
    ["[1¦}", /A comma or \] is needed here/],
    ['{"a": 1¦]', /A comma or } is needed here/],
    ["[1]¦ 2", /Nothing can follow/],
    ["1¦, 2", /Nothing can follow/],
    ['{\n"a": [1,\n2¦', /The \[ of line 2 is not closed/],
    ["{¦", /The \{ of line 1 is not closed/],
    ['["abc¦', /no closing quote/],
    ['["abc\\"¦', /no closing quote/],
    ['["a\\¦', /no closing quote/],
    ['["abc¦\n", 1]', /no closing quote\. A line break inside is written \\n/],
    ['["a¦\tb"]', /written \\t/],
    ['["a¦\u0001b"]', /written \\u0001/],
    ['["a¦\\x"]', /written \\\\/],
    ['["¦\\u12g4"]', /four hexadecimal digits/],
    ["[¦abc]", /^abc is not JSON/],
    ["[¦'a']", /^'a' is not JSON/],
    ["¦01", /^01 is not JSON/],
    ["¦+1", /is not JSON/],
    ["¦1.", /is not JSON/],
    ["¦True", /is not JSON/],
    ["¦NaN", /is not JSON/],
    [`¦${"x".repeat(50)}`, /^x{20}… is not JSON/],
  ]
  for (const [marked, message] of cases) {
    test(JSON.stringify(marked.slice(0, 40)), () => {
      const offset = marked.indexOf("¦")
      const text = marked.replace("¦", "")
      const problem = jsonProblem(text)
      assert.ok(problem !== null)
      // What follows the last space can also be seen as the place of a mistake after it.
      const skipped = text.slice(offset).length - text.slice(offset).trimStart().length
      assert.ok(
        problem.offset === offset || problem.offset === offset + skipped,
        `${problem.offset}`,
      )
      assert.match(problem.message, message)
      assert.throws(() => JSON.parse(text))
    })
  }

  test("there is none in what JSON.parse reads", () => {
    for (const text of [
      '{"a": [1, -2.5e10, 0, true, false, null, "\\u00E9\\n\\/", ""], "": {}}',
      " [ ] ",
      '"\u2028 \u007f"',
      "-0.0E-0",
      '{"a":{"a":[[[]]]}}',
    ]) {
      JSON.parse(text)
      assert.equal(jsonProblem(text), null, text)
    }
  })

  test("it agrees with JSON.parse on texts with one character changed", () => {
    const valid = '{"a": [1, -2.5e1, true], "b\\n": {"c": null, "d": ["x"]}}'
    for (let at = 0; at < valid.length; at++) {
      for (const character of ["", ",", ":", '"', "}", "]", "{", "1", "\\", " ", "\n", "e"]) {
        const text = valid.slice(0, at) + character + valid.slice(at + 1)
        let parses = true
        try {
          JSON.parse(text)
        } catch {
          parses = false
        }
        assert.equal(jsonProblem(text) === null, parses, text)
      }
    }
  })
})
