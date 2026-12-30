import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { parseToml, TomlError, TomlList, type TomlValue } from "./parse.ts"

const parse = (text: string) => parseToml(text, "config.toml")
const list = (...items: TomlValue[]) => new TomlList(items)

describe("values", () => {
  const cases: [string, unknown][] = [
    ['"text"', "text"],
    ['"a \\"b\\" \\\\ \\t\\n\\u00e9\\U0001F600"', 'a "b" \\ \t\né😀'],
    ["'C:\\Users\\Ada'", "C:\\Users\\Ada"],
    ['"# not a comment"', "# not a comment"],
    ['"""\nSELECT "a"\nFROM t"""', 'SELECT "a"\nFROM t'],
    ['"""one \\\n   two"""', "one two"],
    ['"""say "hi""""', 'say "hi"'],
    ["'''\nC:\\a\n'b' '''", "C:\\a\n'b' "],
    ['""', ""],
    ["5432", 5432],
    ["-1_000", -1000],
    ["0xFF", 255],
    ["0o17", 15],
    ["0b101", 5],
    ["1.5", 1.5],
    ["-2.5e-3", -0.0025],
    ["1e3", 1000],
    ["inf", Number.POSITIVE_INFINITY],
    ["-inf", Number.NEGATIVE_INFINITY],
    ["nan", Number.NaN],
    ["true", true],
    ["false", false],
    ["[]", list()],
    ['[1, "a", [true]]', list(1, "a", list(true))],
    ["[ # first\n  1,\n\n  2, # last\n]", list(1, 2)],
    ["{}", {}],
    ["{ a = 1, b.c = 'x', b.d = [2] }", { a: 1, b: { c: "x", d: list(2) } }],
  ]
  for (const [text, expected] of cases) {
    test(JSON.stringify(text), () => {
      assert.deepEqual(parse(`v = ${text} # comment\n`), { v: expected })
    })
  }
})

describe("tables", () => {
  test("headers, sub-tables, dotted and quoted names", () => {
    const text = `
top = 1
a.b = 2
"x y".'z.w' = 3

[profiles.shop-local]
port = 5432
[profiles]
default = "shop-local"
[ profiles . "my db" ]
`
    assert.deepEqual(parse(text), {
      top: 1,
      a: { b: 2 },
      "x y": { "z.w": 3 },
      profiles: { "shop-local": { port: 5432 }, default: "shop-local", "my db": {} },
    })
  })

  test("arrays of tables, with sub-tables that belong to the last one", () => {
    const text = '[[blocks]]\ntitle = "a"\n[blocks.size]\nw = 1\n[[blocks]]\n[[blocks.y]]\nn = 1\n'
    assert.deepEqual(parse(text), {
      blocks: list({ title: "a", size: { w: 1 } }, { y: list({ n: 1 }) }),
    })
  })

  test("Windows line ends, a byte order mark and no final line end", () => {
    const text = '\uFEFF# file\r\n[a]\r\nsql = """\r\nSELECT 1\r\nFROM t"""\r\nn = 1'
    assert.deepEqual(parse(text), { a: { sql: "SELECT 1\nFROM t", n: 1 } })
  })

  test("an empty file is an empty table", () => {
    assert.deepEqual(parse(""), {})
    assert.deepEqual(parse("\n# nothing\n"), {})
  })
})

describe("errors", () => {
  const cases: [name: string, text: string, line: number, column: number, reason: RegExp][] = [
    ["a missing value", "[a]\nport =\n", 2, 7, /Expected a value/],
    ["a missing equals sign", "port 5432\n", 1, 6, /Expected =/],
    ["text without quotes", "host = localhost\n", 1, 8, /localhost is not a value.*quotes/],
    ["an unclosed text", 'a = 1\nhost = "x\nb = 2\n', 2, 8, /never closed/],
    ["an unclosed text of several lines", 'a = 1\ns = """x\ny\n', 2, 5, /never closed/],
    ["an unclosed literal text", "s = 'x\n", 1, 5, /never closed/],
    ["an unclosed list", "a = [1,\n2\n", 1, 5, /never closed/],
    ["a missing comma", "a = [1 2]\n", 1, 8, /Expected , or \]/],
    ["an unclosed header", "\n[a\nb = 1\n", 2, 3, /Expected \]/],
    ["an unclosed inline table", "a = { b = 1\n}", 1, 12, /Expected , or }/],
    ["two values on a line", "a = 1 b = 2\n", 1, 7, /end of the line/],
    ["a duplicate key", "a = 1\n  a = 2\n", 2, 3, /a is already defined/],
    ["a duplicate inline key", "t = { a = 1, a = 2 }\n", 1, 14, /a is already defined/],
    ["a duplicate table", "[a.b]\n[c]\n[a.b]\n", 3, 1, /\[a\.b\] is already defined/],
    ["a list named like a table", "[a]\n[[a]]\n", 2, 1, /already defined/],
    ["a table in a value", "a = 1\n[a.b]\n", 2, 2, /a already has a value/],
    ["dotted keys into a closed table", "[a.b]\n[a]\nb.c = 1\n", 3, 1, /b is already defined/],
    ["an unknown escape", 's = "é\\q"\n', 1, 7, /Unknown escape/],
    ["a surrogate escape", 's = "\\uD800"\n', 1, 6, /Unknown escape/],
    ["a control character", 's = "a\u0000"\n', 1, 7, /Control characters are not allowed/],
    ["an old line end in a comment", "a = 1 # b\rc = 2\n", 1, 10, /Control characters/],
    ["a leading zero", "a = 012\n", 1, 5, /not a value/],
    ["a number too large", "a = 9007199254740993\n", 1, 5, /too large/],
    ["a date", "since = 2026-01-01\n", 1, 9, /Dates are not supported/],
    ["__proto__", "[__proto__]\nread_only = true\n", 1, 2, /__proto__ cannot/],
    ["Windows line ends", "a = 1\r\nb = \r\n", 2, 5, /Expected a value/],
    ["a character of two units", 'a = ["😀" 1]\n', 1, 10, /Expected ,/],
  ]
  for (const [name, text, line, column, reason] of cases) {
    test(name, () => {
      assert.throws(
        () => parseToml(text, "/srv/.postuisql/profiles.toml"),
        (error) => {
          assert.ok(error instanceof TomlError)
          assert.equal(error.file, "/srv/.postuisql/profiles.toml")
          assert.deepEqual([error.line, error.column], [line, column], error.message)
          assert.ok(error.message.startsWith(`${error.file}:${line}:${column}: `))
          assert.match(error.message, reason)
          return true
        },
      )
    })
  }
})
