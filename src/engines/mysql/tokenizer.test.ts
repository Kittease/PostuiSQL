// How MySQL reads a text. What it shares with MariaDB is given to both.
import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { editedTexts } from "../../../test/helpers/edited-texts.ts"
import type { Dialect } from "../../core/index.ts"
import { EditedTokens } from "../../sql/edited-tokens.ts"
import { bindNamedParameters } from "../../sql/parameters.ts"
import { type Token, type TokenKind, tokenize } from "../../sql/tokenizer.ts"
import { mariadbDialect } from "../mariadb/dialect.ts"
import { mysqlDialect } from "./dialect.ts"

/** The tokens of a text without the spaces, such as `keyword select`. */
function read(sql: string, dialect: Dialect): string[] {
  return tokenize(sql, dialect)
    .filter(({ kind }) => kind !== "whitespace")
    .map(({ kind, text }) => `${kind} ${text}`)
}

/** One token that is the whole text, whatever its kind. */
function whole(kind: TokenKind, ...texts: string[]): [string, string[]][] {
  return texts.map((text) => [text, [`${kind} ${text}`]])
}

const shared: [sql: string, tokens: string[]][] = [
  ...whole("quoted-identifier", "`a b`", "`a``b`", '`a"b`', "`a\\`"),
  ...whole("string", "'a''b'", "'a\\'b'", '"a"', '"a""b"', '"a\\"b"', "N'a'", "X'41'", "b'101'"),
  ...whole("line-comment", "# a", "#", "-- a", "--", "--\ta"),
  ...whole("block-comment", "/* a */", "/**/", "/*+ MAX_EXECUTION_TIME(1) */"),
  ...whole("variable", "@a", "@@a", "@@global.a", "@'a b'", '@"a"', "@`a b`", "@a.b$c", "@été"),
  ["5--1", ["number 5", "operator -", "operator -", "number 1"]],
  ["a#b\nc", ["identifier a", "line-comment #b", "identifier c"]],
  ["/* a /* b */ c", ["block-comment /* a /* b */", "identifier c"]],
  ["a!=-1", ["identifier a", "operator !=", "operator -", "number 1"]],
  ["a<=>null", ["identifier a", "operator <=>", "keyword null"]],
  ["a||b&&c", "identifier a|operator |||identifier b|operator &&|identifier c".split(/\|(?=[io])/)],
  ["a->'b'", ["identifier a", "operator ->", "string 'b'"]],
  ["a->>'b'", ["identifier a", "operator ->>", "string 'b'"]],
  ["@a:=1", ["variable @a", "operator :=", "number 1"]],
  ["'a'@'%'", ["string 'a'", "variable @'%'"]],
  ["a=?", ["identifier a", "operator =", "positional-parameter ?"]],
  ["a=:b", ["identifier a", "operator =", "named-parameter :b"]],
  ["a.order", ["identifier a", "punctuation .", "identifier order"]],
  ["div mod xor", ["keyword div", "keyword mod", "keyword xor"]],
  ["from transaction", ["keyword from", "identifier transaction"]],
  ["start transaction", ["keyword start", "keyword transaction"]],
  ["update skip", ["keyword update", "keyword skip"]],
  [
    "/*!50001 select */ a",
    ["punctuation /*!50001", "keyword select", "punctuation */", "identifier a"],
  ],
  ["/*!select*/", ["punctuation /*!", "keyword select", "punctuation */"]],
  ["/*!a/* b */*/", "punctuation /*!,identifier a,block-comment /* b */,punctuation */".split(",")],
  [
    "delimiter $$\na; b$$\ndelimiter ;\nc;",
    [
      "line-comment delimiter $$",
      "identifier a",
      "punctuation ;",
      "identifier b",
      "delimiter $$",
      "line-comment delimiter ;",
      "identifier c",
      "delimiter ;",
    ],
  ],
  ["select delimiter", ["keyword select", "identifier delimiter"]],
]

function describeTokens(tokens: readonly Token[]): string[] {
  return tokens.map(({ kind, text, start, end, closed }) =>
    JSON.stringify([kind, text, start, end, closed]),
  )
}

/** Texts that are cut anywhere, to change them as someone who types does. */
const pieces = [
  "delimiter $$\n",
  "select `a`; b$$\n",
  "delimiter ;\n",
  "/*!50001 a */ ",
  "-- 'b\n",
  "@'c' ",
  "'d\\' ",
  "# e\n",
]

for (const [name, dialect] of [
  ["MySQL", mysqlDialect],
  ["MariaDB", mariadbDialect],
] as const) {
  describe(`${name} reads`, () => {
    for (const [sql, tokens] of shared) {
      test(JSON.stringify(sql), () => assert.deepEqual(read(sql, dialect), tokens))
    }

    test("what is not closed yet", () => {
      for (const sql of ["'a", '"a', "`a", "/* a"]) {
        assert.equal(tokenize(sql, dialect).at(-1)?.closed, false, sql)
      }
    })

    test("a text that changes as it reads the whole of it", () => {
      const edited = new EditedTokens(dialect)
      const check = (text: string) =>
        assert.deepEqual(
          describeTokens(edited.read(text.split("\n"))),
          describeTokens(tokenize(text, dialect)),
          JSON.stringify(text),
        )
      const text = pieces.join("")
      for (let length = 0; length <= text.length; length++) check(text.slice(0, length))
      for (let start = 0; start <= text.length; start++) check(text.slice(start))
      for (const other of editedTexts(1, 300)) check(other)
    })

    test("named parameters, which it takes as question marks", () => {
      const { sql, names } = bindNamedParameters("select :a, `:b`, ':c', :d, :a # :e", dialect)
      assert.equal(sql, "select ?, `:b`, ':c', ?, ? # :e")
      assert.deepEqual(names, ["a", "d", "a"])
    })
  })
}

describe("MySQL alone reads", () => {
  const cases: [sql: string, tokens: string[]][] = [
    ...whole("string", "$$a; b$$", "$js$a$js$"),
    ...whole("block-comment", "/*M! a */"),
    ["lateral rank", ["keyword lateral", "identifier rank"]],
    ["current_role", ["identifier current_role"]],
  ]
  for (const [sql, tokens] of cases) {
    test(JSON.stringify(sql), () => assert.deepEqual(read(sql, mysqlDialect), tokens))
  }
})
