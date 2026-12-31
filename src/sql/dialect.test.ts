// What `src/sql` takes from the dialect it is given. The rules of PostgreSQL are in the other tests.
import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { inventedDialect } from "../core/fakes/index.ts"
import { postgresqlDialect } from "../engines/postgresql/dialect.ts"
import { EditedTokens } from "./edited-tokens.ts"
import { relationsRead } from "./relations-read.ts"
import { splitStatements, statementAt } from "./statements.ts"
import { type TokenKind, tokenize } from "./tokenizer.ts"

/** The tokens of `sql` in the invented dialect, without the spaces. */
function read(sql: string): [TokenKind, string][] {
  return tokenize(sql, inventedDialect)
    .filter(({ kind }) => kind !== "whitespace")
    .map(({ kind, text }) => [kind, text])
}

describe("the tokenizer follows the dialect for", () => {
  const cases: [name: string, sql: string, tokens: [TokenKind, string][]][] = [
    [
      "line comments",
      "1 # a\n--2",
      [
        ["number", "1"],
        ["line-comment", "# a"],
        ["operator", "-"],
        ["operator", "-"],
        ["number", "2"],
      ],
    ],
    [
      "a comment right after an operator",
      "1 +# a",
      [
        ["number", "1"],
        ["operator", "+"],
        ["line-comment", "# a"],
      ],
    ],
    [
      "comments that do not nest",
      "/* a /* b */ c",
      [
        ["block-comment", "/* a /* b */"],
        ["identifier", "c"],
      ],
    ],
    [
      "strings, their quotes and their escapes",
      `"a\\"b""c" 'd\\'e'`,
      [
        ["string", `"a\\"b""c"`],
        ["string", "'d\\'e'"],
      ],
    ],
    ["quoted names", "`a``b`", [["quoted-identifier", "`a``b`"]]],
    [
      "parameters",
      "a=?",
      [
        ["identifier", "a"],
        ["operator", "="],
        ["positional-parameter", "?"],
      ],
    ],
    [
      "dollar quotes",
      "$$a$$",
      [
        ["unknown", "$"],
        ["unknown", "$"],
        ["identifier", "a$$"],
      ],
    ],
    [
      "keywords",
      "select fetch",
      [
        ["identifier", "select"],
        ["keyword", "fetch"],
      ],
    ],
  ]
  for (const [name, sql, tokens] of cases) {
    test(name, () => assert.deepEqual(read(sql), tokens))
  }
})

test("the tokens of an edited text are those of its dialect", () => {
  const edited = new EditedTokens(inventedDialect)
  edited.read(["fetch 1", "from a"])
  const lines = ["fetch 1 # it's", "from `a`"]
  assert.deepEqual(edited.read(lines), tokenize(lines.join("\n"), inventedDialect))
})

test("the kind, the writes and the risks of a statement are those of the dialect", () => {
  const sql = "erase a; delete from a"
  const [erase, other] = splitStatements(sql, inventedDialect)
  assert.equal(erase?.writes, true)
  assert.deepEqual(erase?.risks, ["delete-without-where"])
  assert.equal(other?.kind, "other")
  assert.deepEqual(other?.risks, [])
  const [unknown, deletion] = splitStatements(sql, postgresqlDialect)
  assert.deepEqual(unknown?.risks, [])
  assert.deepEqual(deletion?.risks, ["delete-without-where"])
})

test("the dialect tells which semicolons end a statement", () => {
  const sql = "body a; b done; fetch `c;d` # e;"
  const texts = splitStatements(sql, inventedDialect).map(({ text }) => text)
  assert.deepEqual(texts, ["body a; b done", "fetch `c;d`"])
  assert.equal(statementAt(sql, 9, inventedDialect)?.text, "body a; b done")
})

test("the relations of a statement are read with the tokens of the dialect", () => {
  const sql = 'SELECT * FROM a # "\n, b'
  const paths = relationsRead(sql, {
    lexical: {
      lineComment: inventedDialect.lexical.lineComment,
      nestedComments: false,
      stringStart: inventedDialect.lexical.stringStart,
      hasEscapes: inventedDialect.lexical.hasEscapes,
      dollarQuotes: false,
      quotedNameStart: inventedDialect.lexical.quotedNameStart,
      positionalParameter: inventedDialect.lexical.positionalParameter,
      operatorCharacters: inventedDialect.lexical.operatorCharacters,
      isKeyword: postgresqlDialect.lexical.isKeyword,
    },
    words: inventedDialect.words,
    classify: inventedDialect.classify,
    nesting: inventedDialect.nesting,
  })
  assert.deepEqual(paths, [["a"], ["b"]])
})
