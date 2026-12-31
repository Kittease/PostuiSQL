// What `src/sql` takes from the dialect it is given. The rules of PostgreSQL are in the other tests.
import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { inventedDialect } from "../core/fakes/index.ts"
import type { Dialect } from "../core/index.ts"
import { postgresqlDialect } from "../engines/postgresql/dialect.ts"
import { EditedTokens } from "./edited-tokens.ts"
import {
  bindNamedParameters,
  messageBeforeBinding,
  namedParameters,
  positionBeforeBinding,
} from "./parameters.ts"
import { relationsRead } from "./relations-read.ts"
import {
  addCondition,
  addSort,
  type Condition,
  clearFilters,
  readFilters,
  type Sort,
} from "./rewrite.ts"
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

/** The invented dialect with the keywords of PostgreSQL, for the statements that `src/sql` edits. */
const withKeywords: Dialect = {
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
  quoteIdentifier: inventedDialect.quoteIdentifier,
  foldIdentifier: inventedDialect.foldIdentifier,
  relationName: inventedDialect.relationName,
  literal: inventedDialect.literal,
  asText: inventedDialect.asText,
  matches: inventedDialect.matches,
  placeholder: inventedDialect.placeholder,
  repeatsPlaceholders: inventedDialect.repeatsPlaceholders,
  ordersNulls: inventedDialect.ordersNulls,
}

test("the relations of a statement are read with the tokens of the dialect", () => {
  assert.deepEqual(relationsRead('SELECT * FROM a # "\n, b', withKeywords), [["a"], ["b"]])
})

describe("parameters without a number", () => {
  const sql = "a > :since and b = :status or c < :since"

  test("a name that is used twice is sent twice, in the order of the text", () => {
    const bound = bindNamedParameters(sql, inventedDialect)
    assert.equal(bound.sql, "a > ? and b = ? or c < ?")
    assert.deepEqual(bound.names, ["since", "status", "since"])
    // Where a parameter has a number, each value is sent once.
    const numbered = bindNamedParameters(sql, postgresqlDialect)
    assert.equal(numbered.sql, "a > $1 and b = $2 or c < $1")
    assert.deepEqual(numbered.names, ["since", "status"])
  })

  test("its value is asked once", () => {
    assert.deepEqual(namedParameters(sql, inventedDialect), ["since", "status"])
  })

  test("those that were typed are counted", () => {
    assert.equal(bindNamedParameters("a = ? and b = ?", inventedDialect).positional, 2)
    assert.equal(bindNamedParameters("a = '?' # ?", inventedDialect).positional, 0)
  })

  test("a position after them is found in the text that was typed", () => {
    const sent = bindNamedParameters(sql, inventedDialect).sql
    const at = positionBeforeBinding(sql, sent.indexOf("c <") + 1, inventedDialect)
    assert.equal(at, sql.indexOf("c <") + 1)
  })

  test("the client names them by their place, and the words of the server are left alone", () => {
    const bound = bindNamedParameters(sql, inventedDialect)
    const nameIn = (message: string) => messageBeforeBinding(message, bound, inventedDialect)
    assert.equal(nameIn("$3: not a date."), ":since: not a date.")
    assert.equal(nameIn("no parameter $3"), "no parameter $3")
  })
})

describe("a filter and a sort", () => {
  const sql = "SELECT * FROM `a`"

  test("are written as the dialect writes names and values, and read back", () => {
    const value = 'x\\"y'
    const name: Condition = { kind: "column", column: "my `b`", operator: "=", values: [value] }
    const filtered = addCondition(sql, name, withKeywords)
    assert.equal(filtered, `${sql}\nWHERE \`my \`\`b\`\`\` = "x\\\\""y"`)
    const sort: Sort = { kind: "column", column: "B", descending: true }
    const sorted = addSort(filtered, sort, withKeywords)
    assert.equal(sorted, `${filtered}\nORDER BY \`B\` DESC`)
    assert.deepEqual(readFilters(sorted, withKeywords), { conditions: [name], sorts: [sort] })
    assert.equal(clearFilters(sorted, withKeywords), sql)
  })

  test("a string with another escape stays as it was typed", () => {
    const typed = "b = 'x\\ny'"
    assert.deepEqual(readFilters(`${sql} WHERE ${typed}`, withKeywords), {
      conditions: [{ kind: "raw", sql: typed }],
      sorts: [],
    })
  })

  test("a name without quotes is the one that the dialect reads", () => {
    const sortsIn = (dialect: Dialect) =>
      readFilters("SELECT * FROM a ORDER BY Total", dialect)?.sorts
    assert.deepEqual(sortsIn(withKeywords), [
      { kind: "column", column: "Total", descending: false },
    ])
    assert.deepEqual(sortsIn(postgresqlDialect), [
      { kind: "column", column: "total", descending: false },
    ])
  })

  test("the place of nulls is refused, and not read, when the dialect cannot say it", () => {
    const sort: Sort = { kind: "column", column: "b", descending: false, nulls: "first" }
    assert.throws(() => addSort(sql, sort, withKeywords), {
      message: "This database cannot sort NULL first or last. Sort without it.",
    })
    assert.deepEqual(readFilters(`${sql} ORDER BY b NULLS FIRST`, withKeywords)?.sorts, [
      { kind: "raw", sql: "b NULLS FIRST" },
    ])
  })
})
