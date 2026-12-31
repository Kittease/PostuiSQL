import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { type EnvVariable, readEnvVariable } from "./env-file.ts"

const read = (text: string) => readEnvVariable(text, "URL")
const found = (value: string): EnvVariable => ({ kind: "found", value })
const missing: EnvVariable = { kind: "missing" }

describe("a value", () => {
  for (const [text, value] of [
    ["URL=postgres://a@b/c", "postgres://a@b/c"],
    ["  export  URL = postgres://a@b/c  ", "postgres://a@b/c"],
    ["URL=postgres://a:p#w@b/c # the local one", "postgres://a:p#w@b/c"],
    ['URL="a b" # comment', "a b"],
    [String.raw`URL="a\"b\\c\$d\n"`, String.raw`a"b\c$d\n`],
    [String.raw`URL='a\"b # $x' `, String.raw`a\"b # $x`],
    // biome-ignore lint/suspicious/noTemplateCurlyInString: single quotes keep it as it is.
    ["URL='a${b}'", "a${b}"],
    ["# URL=old\r\nOTHER=1\r\nURL=new\r\n", "new"],
    ["URL=first\nURL=last", "last"],
    ["URL=a\nexport URL", "a"],
  ] as const) {
    test(`is read from ${JSON.stringify(text)}`, () => {
      assert.deepEqual(read(text), found(value))
    })
  }

  test("is missing when it is empty, commented out or that of another name", () => {
    for (const text of ["", "URL=", 'URL=""', "URL= # none", "#URL=a", "URL_TEST=a", "MY.URL=a"]) {
      assert.deepEqual(read(text), missing, text)
    }
  })
})

describe("the other variables", () => {
  test("can have several lines, which are not read", () => {
    assert.deepEqual(read('KEY="-----BEGIN\nURL=inside\n-----END"\nURL=after'), found("after"))
    assert.deepEqual(read("KEY='a\nURL=inside\n' # end"), missing)
  })

  test("do not hide the value when they are wrong", () => {
    assert.deepEqual(read("KEY=\"it is not closed\nnot a line\n=\nURL=a\nB='c'"), found("a"))
    assert.deepEqual(read('KEY="open\nURL=a\nB="c"'), found("a"))
  })
})

describe("a line that is wrong", () => {
  for (const [text, line, reason] of [
    ['A=1\nURL="hunter2', 2, /quote that is not closed/],
    ["URL='hunter2'x", 1, /text after the closing quote/],
    ["URL: hunter2", 1, /has no "=" after URL/],
    // biome-ignore lint/suspicious/noTemplateCurlyInString: this is what the file has.
    ['URL="postgres://a:hunter2@${HOST}/c"', 1, /uses another variable/],
  ] as const) {
    test(`is told without its value: ${JSON.stringify(text)}`, () => {
      const variable = read(text)
      assert.ok(variable.kind === "wrong")
      assert.equal(variable.line, line)
      assert.match(variable.reason, reason)
      assert.doesNotMatch(variable.reason, /hunter2/)
    })
  }
})
