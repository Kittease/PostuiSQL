// What `src/sql` takes from the dialect it is given. The rules of PostgreSQL are in the other tests.
import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { createShopDatabase, fakeColumn, fakeTable, inventedDialect } from "../core/fakes/index.ts"
import type { Dialect } from "../core/index.ts"
import { postgresqlDialect } from "../engines/postgresql/dialect.ts"
import { complete, type SuggestionKind } from "./complete.ts"
import { EditedTokens } from "./edited-tokens.ts"
import { formatSql } from "./format.ts"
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
  removeCondition,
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
      "parameters with a name",
      "&a :b @c",
      [
        ["named-parameter", "&a"],
        ["named-parameter", ":b"],
        ["unknown", "@"],
        ["identifier", "c"],
      ],
    ],
    [
      "a fixed list of operators",
      "a!=-1",
      [
        ["identifier", "a"],
        ["operator", "!="],
        ["operator", "-"],
        ["number", "1"],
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
    [
      "a list of operators",
      "a!=-1*/2",
      [
        ["identifier", "a"],
        ["operator", "!="],
        ["operator", "-"],
        ["number", "1"],
        ["operator", "*"],
        ["operator", "/"],
        ["number", "2"],
      ],
    ],
    [
      "variables",
      "%a=%b",
      [
        ["variable", "%a"],
        ["operator", "="],
        ["variable", "%b"],
      ],
    ],
    [
      "comments that the server runs",
      "/*> erase /* b */ a */*/* c */b",
      [
        ["punctuation", "/*>"],
        ["keyword", "erase"],
        ["block-comment", "/* b */"],
        ["identifier", "a"],
        ["punctuation", "*/"],
        ["operator", "*"],
        ["block-comment", "/* c */"],
        ["identifier", "b"],
      ],
    ],
    [
      "the command that changes what ends a statement",
      "until $$ now\nfetch; a$$\n  until ;\nb;",
      [
        ["line-comment", "until $$ now"],
        ["keyword", "fetch"],
        ["punctuation", ";"],
        ["identifier", "a"],
        ["delimiter", "$$"],
        ["line-comment", "until ;"],
        ["identifier", "b"],
        ["delimiter", ";"],
      ],
    ],
    [
      "a word that ends the statements, which a longer word does not",
      "until go\ngone go",
      [
        ["line-comment", "until go"],
        ["identifier", "gone"],
        ["delimiter", "go"],
      ],
    ],
    [
      "no such command in the middle of a statement or of a line",
      "a\nuntil $$; until b",
      [
        ["identifier", "a"],
        ["identifier", "until"],
        ["unknown", "$"],
        ["unknown", "$"],
        ["delimiter", ";"],
        ["identifier", "until"],
        ["identifier", "b"],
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

test("an edit that changes how all that follows is read", () => {
  const edited = new EditedTokens(inventedDialect)
  const end = ["a b */* c", "d; e$$ f", "g */ h"]
  for (const start of ["fetch", "/*> fetch", "", "until $$", "  until $$", "until ;", "fetch"]) {
    const lines = [start, ...end]
    assert.deepEqual(edited.read(lines), tokenize(lines.join("\n"), inventedDialect), start)
  }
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

test("what was chosen to end the statements ends them, and the command is in none", () => {
  const sql = "until //\nfetch a; b//\nbody c; d//\nuntil ;\nerase e; f"
  const statements = splitStatements(sql, inventedDialect)
  const texts = statements.map(({ text }) => text)
  assert.deepEqual(texts, ["fetch a; b", "body c; d", "erase e", "f"])
  assert.equal(statements[2]?.writes, true)
})

test("a filter goes around a query that has a comment that the server runs", () => {
  const sql = "SELECT * FROM a WHERE b = 1 /*> AND c = 2 */"
  assert.deepEqual(readFilters(sql, withKeywords), { conditions: [], sorts: [] })
  const filtered = addCondition(sql, { kind: "raw", sql: "d = 3" }, withKeywords)
  assert.equal(filtered, `SELECT * FROM (${sql}) AS q\nWHERE d = 3`)
  assert.equal(removeCondition(filtered, 0, withKeywords), sql)
})

/**
 * The invented dialect with the keywords of PostgreSQL, for what reads or edits a statement: it looks
 * for clauses such as `FROM`, which are the same everywhere.
 */
const withKeywords: Dialect = {
  lexical: {
    lineComment: inventedDialect.lexical.lineComment,
    nestedComments: false,
    stringStart: inventedDialect.lexical.stringStart,
    hasEscapes: inventedDialect.lexical.hasEscapes,
    dollarQuotes: false,
    quotedNameStart: inventedDialect.lexical.quotedNameStart,
    positionalParameter: inventedDialect.lexical.positionalParameter,
    namedParameter: inventedDialect.lexical.namedParameter,
    operatorCharacters: inventedDialect.lexical.operatorCharacters,
    operator: inventedDialect.lexical.operator,
    variable: inventedDialect.lexical.variable,
    executedComment: inventedDialect.lexical.executedComment,
    delimiterCommand: inventedDialect.lexical.delimiterCommand,
    isKeyword: (word, previous) =>
      postgresqlDialect.lexical.isKeyword(word, previous) ||
      inventedDialect.lexical.isKeyword(word, previous),
  },
  words: {
    precedesPassword: inventedDialect.words.precedesPassword,
    // USER can be a name here.
    isReserved: (word) => word !== "user" && postgresqlDialect.words.isReserved(word),
    looserThanAnd: inventedDialect.words.looserThanAnd,
    completion: inventedDialect.words.completion,
    format: inventedDialect.words.format,
  },
  classify: inventedDialect.classify,
  nesting: inventedDialect.nesting,
  quoteIdentifier: inventedDialect.quoteIdentifier,
  foldIdentifier: inventedDialect.foldIdentifier,
  ignoresNameCase: inventedDialect.ignoresNameCase,
  relationName: inventedDialect.relationName,
  literal: inventedDialect.literal,
  asText: inventedDialect.asText,
  matches: inventedDialect.matches,
  placeholder: inventedDialect.placeholder,
  repeatsPlaceholders: inventedDialect.repeatsPlaceholders,
  ordersNulls: inventedDialect.ordersNulls,
  booleans: inventedDialect.booleans,
  isSystemSchema: inventedDialect.isSystemSchema,
  searchedFirst: inventedDialect.searchedFirst,
  transaction: inventedDialect.transaction,
  commits: inventedDialect.commits,
  identityOverride: inventedDialect.identityOverride,
  defaultRow: inventedDialect.defaultRow,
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

  test("an operator that binds less tightly than AND goes between parentheses", () => {
    const other: Condition = { kind: "raw", sql: "c" }
    const written = (condition: string, dialect: Dialect) =>
      addCondition(`SELECT * FROM a WHERE ${condition}`, other, dialect)
    for (const condition of ["a / b", "a AND b / c"]) {
      const sql = `SELECT * FROM a WHERE ${condition}`
      const added = `SELECT * FROM a WHERE (${condition})\n  AND c`
      assert.equal(written(condition, withKeywords), added)
      assert.deepEqual(readFilters(added, withKeywords)?.conditions, [
        { kind: "raw", sql: condition },
        other,
      ])
      assert.equal(removeCondition(added, 1, withKeywords), sql)
    }
    assert.equal(written("a / b", postgresqlDialect), "SELECT * FROM a WHERE a / b\n  AND c")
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

describe("the completion follows the dialect for", () => {
  const table = (oid: number, schema: string, name: string, column: string) =>
    fakeTable({ oid, schema, name, columns: [fakeColumn(column, "text")], rows: [] })
  const database = createShopDatabase()
  database.tables.push(
    table(17000, "hidden", "orders", "secret_id"),
    table(17001, "pg_catalog", "pg_class", "relname"),
    table(17002, "public", "a`b", "id"),
  )
  const catalog = database.snapshot()

  /** What is suggested at the `|` of the text. */
  function suggest(marked: string, kind?: SuggestionKind): string[] {
    const cursor = marked.indexOf("|")
    return complete(marked.replace("|", ""), cursor, catalog, withKeywords)
      .suggestions.filter((suggestion) => kind === undefined || suggestion.kind === kind)
      .map(({ text }) => text)
  }

  const cases: [name: string, marked: string, kind: SuggestionKind, texts: string[]][] = [
    ["the start of a statement", "|", "keyword", ["FETCH", "ERASE"]],
    ["the start of a query", "SELECT * FROM (|", "keyword", ["FETCH"]],
    ["the options of EXPLAIN", "EXPLAIN |", "keyword", ["FETCH", "SLOWLY"]],
    ["what follows a value in a clause", "SELECT * FROM a |", "keyword", ["KEEPING"]],
    ["what follows a keyword", "body |", "keyword", ["OF"]],
    ["the keywords that are values", "SELECT 1 FROM done |", "keyword", ["KEEPING"]],
    ["every other keyword", "SELECT era|", "keyword", ["ERASE"]],
    ["the start of an expression", "SELECT noth|", "keyword", ["NOTHING"]],
    ["functions", "SELECT tal|", "function", ["tally("]],
    ["functions that return rows", "SELECT * FROM |", "function", ["spread("]],
    ["what comes before a relation", "SELECT * FROM |", "keyword", ["EVERY"]],
    ["the quotes of a name that needs them", "SELECT * FROM a|", "relation", ["`a``b`"]],
    ["the quotes that are typed", "SELECT * FROM `a|", "relation", ["`a``b`"]],
    ["the names that quotes hold", "SELECT `a``b`.| FROM `a``b`", "column", ["`id`"]],
  ]
  for (const [name, marked, kind, texts] of cases) {
    test(name, () => {
      const found = suggest(marked, kind)
      assert.deepEqual(found.slice(0, texts.length), texts)
      if (kind !== "relation") assert.equal(found.length, texts.length)
    })
  }

  test("the schemas of the system", () => {
    const schemas = suggest("SELECT * FROM |", "schema")
    assert.ok(schemas.includes("`pg_catalog`"))
    assert.ok(!schemas.includes("`hidden`"))
    const relations = suggest("SELECT * FROM |", "relation")
    assert.ok(relations.includes("`pg_catalog`.`pg_class`"))
    assert.ok(!relations.includes("`hidden`.`orders`"))
  })

  test("names whose case does not count", () => {
    assert.ok(suggest("SELECT | FROM `ORDERS`", "column").includes("`secret_id`"))
    const ofPostgresql = complete('SELECT  FROM "ORDERS"', 7, catalog, postgresqlDialect)
    assert.ok(ofPostgresql.suggestions.every(({ kind }) => kind !== "column"))
  })

  test("DEFAULT as a value", () => {
    assert.ok(!suggest("UPDATE orders SET id = |", "keyword").includes("DEFAULT"))
    const text = "UPDATE orders SET id = "
    const ofPostgresql = complete(text, text.length, catalog, postgresqlDialect)
    assert.ok(ofPostgresql.suggestions.some((suggestion) => suggestion.text === "DEFAULT"))
  })

  test("the schemas that are searched before the others", () => {
    assert.deepEqual(suggest("SELECT o.| FROM orders o", "column"), ["`secret_id`"])
  })

  test("the keywords that cannot be a name", () => {
    assert.deepEqual(suggest("SELECT fetch.| FROM orders AS fetch", "column"), [])
    assert.deepEqual(suggest("SELECT user.| FROM orders AS user", "column"), ["`secret_id`"])
  })
})

describe("the formatter follows the dialect for", () => {
  const cases: [name: string, sql: string, formatted: string][] = [
    ["the operators without a left side", "select (! a), (~ b)", "SELECT (!a), (~ b)"],
    ["the keywords that are values", "select done ! a", "SELECT DONE ! a"],
    ["the keywords written like a function", "select secret (a)", "SELECT SECRET(a)"],
    [
      "the keywords that stay so after AS",
      "select a as body, b as erase",
      "SELECT a AS BODY, b AS erase",
    ],
  ]
  for (const [name, sql, formatted] of cases) {
    test(name, () => assert.equal(formatSql(sql, withKeywords), formatted))
  }
})

test("a filter reads as a name what the dialect does not reserve", () => {
  const sql = "SELECT * FROM user"
  const condition: Condition = { kind: "raw", sql: "a = 1" }
  assert.equal(addCondition(sql, condition, withKeywords), `${sql}\nWHERE a = 1`)
  const wrapped = `SELECT * FROM (${sql}) AS q\nWHERE a = 1`
  assert.equal(addCondition(sql, condition, postgresqlDialect), wrapped)
})
