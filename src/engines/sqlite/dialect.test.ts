// The SQL of SQLite, read and written by the functions of `src/sql`, and checked with a real SQLite
// where it can tell who is right: that of Node.
// Not run natively: scriptc compiles deepEqual only for two values of the same type.
// `test/programs/config/sqlite-dialect.ts` compares the dialect natively.
import assert from "node:assert/strict"
import { DatabaseSync } from "node:sqlite"
import { describe, test } from "node:test"
import { createShopDatabase, fakeColumn, fakeTable } from "../../core/fakes/index.ts"
import { complete, type SuggestionKind } from "../../sql/complete.ts"
import { EditedTokens } from "../../sql/edited-tokens.ts"
import { formatSql } from "../../sql/format.ts"
import { bindNamedParameters, namedParameters } from "../../sql/parameters.ts"
import { relationsRead } from "../../sql/relations-read.ts"
import { addCondition, addSort, clearFilters, readFilters } from "../../sql/rewrite.ts"
import { splitStatements, statementAt } from "../../sql/statements.ts"
import { type TokenKind, tokenize } from "../../sql/tokenizer.ts"
import { hasPassword } from "../../ui/history/entries.ts"
import { describeRisks } from "../../ui/run/report.ts"
import { completionWords } from "./completion-words.ts"
import { sqliteDialect } from "./dialect.ts"
import { allKeywords, quoteIdentifier, reservedKeywords } from "./keywords.ts"
import { heldOtherwise, typeNumbers } from "./values.ts"

/** The first value of the first row that a real SQLite gives. */
function answerOf(sql: string, setup = "", ...params: string[]): unknown {
  const db = new DatabaseSync(":memory:")
  try {
    db.exec(setup)
    const row = db.prepare(sql).get(...params)
    return row === undefined ? undefined : Object.values(row)[0]
  } finally {
    db.close()
  }
}

describe("the tokenizer reads", () => {
  const cases: [name: string, sql: string, tokens: [TokenKind, string][]][] = [
    [
      "the three quotes of a name",
      '"a""b" `a``b` [a b]',
      [
        ["quoted-identifier", '"a""b"'],
        ["quoted-identifier", "`a``b`"],
        ["quoted-identifier", "[a b]"],
      ],
    ],
    [
      "a bracket that the first one closes",
      "[a]]",
      [
        ["quoted-identifier", "[a]"],
        ["punctuation", "]"],
      ],
    ],
    [
      "every form of parameter",
      "? ?1 :name @name $name :1 $é",
      [
        ["positional-parameter", "?"],
        ["positional-parameter", "?1"],
        ["named-parameter", ":name"],
        ["named-parameter", "@name"],
        ["named-parameter", "$name"],
        ["named-parameter", ":1"],
        ["named-parameter", "$é"],
      ],
    ],
    [
      "an operator and the sign that follows it",
      "a!=-1||-2=~3->>'$'",
      [
        ["identifier", "a"],
        ["operator", "!="],
        ["operator", "-"],
        ["number", "1"],
        ["operator", "||"],
        ["operator", "-"],
        ["number", "2"],
        ["operator", "="],
        ["operator", "~"],
        ["number", "3"],
        ["operator", "->>"],
        ["string", "'$'"],
      ],
    ],
    [
      "strings without escapes, and blobs",
      "'a\\' x'ff' E 'a'",
      [
        ["string", "'a\\'"],
        ["string", "x'ff'"],
        ["identifier", "E"],
        ["string", "'a'"],
      ],
    ],
    [
      "comments that do not nest",
      "/* a /* b */ c -- d",
      [
        ["block-comment", "/* a /* b */"],
        ["identifier", "c"],
        ["line-comment", "-- d"],
      ],
    ],
    [
      "a comment that a carriage return does not end",
      "1 -- a\r, 2\r\n3",
      [
        ["number", "1"],
        ["line-comment", "-- a\r, 2"],
        ["number", "3"],
      ],
    ],
    ["a name that is not closed", "[a b", [["quoted-identifier", "[a b"]]],
  ]
  for (const [name, sql, tokens] of cases) {
    test(name, () => {
      const read = tokenize(sql, sqliteDialect)
      assert.equal(read.map(({ text }) => text).join(""), sql)
      const found = read.filter(({ kind }) => kind !== "whitespace")
      assert.deepEqual(
        found.map(({ kind, text }) => [kind, text]),
        tokens,
      )
    })
  }

  test("an edited text as it reads the whole text", () => {
    const edited = new EditedTokens(sqliteDialect)
    edited.read(["select [a", "b] from t", "where x = @y"])
    const lines = ["select [a]", "b] from t -- [", "where x = @y"]
    assert.deepEqual(edited.read(lines), tokenize(lines.join("\n"), sqliteDialect))
  })
})

describe("the words", () => {
  const setup = (word: string) =>
    `CREATE TABLE t("${word}"); INSERT INTO t VALUES (42); CREATE TABLE "${word}"(a);
    INSERT INTO "${word}" VALUES (42)`

  test("that need no quotes are read as a name everywhere by SQLite", () => {
    const bare = allKeywords
      .map((word) => word.toLowerCase())
      .filter((w) => quoteIdentifier(w) === w)
    assert.ok(bare.includes("key"))
    for (const word of bare) {
      const queries = [
        `SELECT ${word} FROM t WHERE NOT ${word} = 1 AND ${word} LIKE '42' ORDER BY ${word} DESC`,
        `SELECT CASE WHEN ${word} THEN ${word} ELSE ${word} END FROM t`,
        `SELECT sum(${word}) OVER (PARTITION BY ${word} ORDER BY ${word}) FROM t`,
        `SELECT * FROM (SELECT ${word} FROM t) AS q WHERE ${word} = 42`,
        `SELECT ${word}.a FROM ${word} WHERE a = 42`,
        `SELECT ${word}.a FROM main.${word} ${word}`,
      ]
      for (const sql of queries) assert.equal(answerOf(sql, setup(word)), 42, sql)
    }
  })

  test("that SQLite refuses as a name are all reserved", () => {
    const refused = allKeywords.filter((word) => {
      try {
        return answerOf(`SELECT ${word} FROM t WHERE ${word} = 42`, setup(word)) !== 42
      } catch {
        return true
      }
    })
    assert.ok(refused.length > 50)
    assert.deepEqual(
      refused.filter((word) => !reservedKeywords.has(word.toLowerCase())),
      [],
    )
  })

  test("the functions that are offered exist", () => {
    const db = new DatabaseSync(":memory:")
    const names = (sql: string) =>
      new Set(
        db
          .prepare(sql)
          .all()
          .map(({ name }) => String(name)),
      )
    const functions = names("SELECT name FROM pragma_function_list")
    for (const { name, returnsRows } of completionWords.functions) {
      if (!returnsRows) assert.ok(functions.has(name), name)
      // It fails when there is no such table.
      else db.prepare(`SELECT * FROM ${name}`)
    }
    db.close()
  })
})

describe("a text is split where SQLite ends a statement", () => {
  const scripts: [name: string, sql: string, count: number][] = [
    ["quotes", "SELECT 1 AS [a;b], 2 AS `c;d`, 3 AS \"e;f\", ';'; SELECT 2", 2],
    [
      "the body of a trigger",
      `CREATE TRIGGER logged AFTER INSERT ON orders WHEN new.id > 1 BEGIN
         UPDATE orders SET note = CASE WHEN id = 1 THEN 'a' ELSE 'b' END;
         DELETE FROM log;
       END;
       INSERT INTO log VALUES (2)`,
      2,
    ],
    [
      "a temporary trigger",
      "CREATE TEMP TRIGGER IF NOT EXISTS a BEFORE DELETE ON log BEGIN SELECT 1; END; SELECT 1;",
      2,
    ],
    [
      "a trigger and a table named begin",
      `CREATE TABLE begin(begin); CREATE TRIGGER begin AFTER UPDATE OF begin ON main.begin
       BEGIN DELETE FROM log; END; SELECT 1`,
      3,
    ],
    [
      "a table with the name of a word that comes before one",
      `CREATE TABLE of(a); CREATE TABLE trigger(a);
       CREATE TRIGGER a AFTER INSERT ON of BEGIN DELETE FROM log; END;
       CREATE TRIGGER trigger AFTER INSERT ON trigger BEGIN DELETE FROM log; END; SELECT 1`,
      5,
    ],
    ["a transaction", "BEGIN; DELETE FROM log; END; SELECT 1", 4],
    ["a comment", "SELECT 1 /* ; */; -- a; b\nSELECT 2", 2],
  ]
  const setup = "CREATE TABLE orders(id, note); CREATE TABLE log(a); INSERT INTO log VALUES (1);"
  for (const [name, sql, count] of scripts) {
    test(name, () => {
      const statements = splitStatements(sql, sqliteDialect)
      assert.equal(statements.length, count)
      const whole = new DatabaseSync(":memory:")
      const parts = new DatabaseSync(":memory:")
      whole.exec(setup + sql)
      parts.exec(setup)
      // `prepare` only takes the first statement, as our connection will.
      for (const { text } of statements) parts.prepare(text).all()
      const read = (db: DatabaseSync) => [
        db.prepare("SELECT name, sql FROM sqlite_schema ORDER BY name").all(),
        db.prepare("SELECT * FROM log").all(),
      ]
      const [schema, log] = read(parts)
      assert.deepEqual([schema, log], read(whole))
    })
  }

  test("a trigger that is being typed keeps what follows it", () => {
    const sql = "CREATE TRIGGER a AFTER INSERT ON b BEGIN DELETE FROM log; "
    assert.equal(splitStatements(sql, sqliteDialect).length, 1)
    assert.equal(statementAt(sql, sql.indexOf("DELETE"), sqliteDialect)?.start, 0)
  })

  test("a trigger without a body does not", () => {
    const sql = "CREATE TRIGGER a AFTER INSERT ON b; SELECT 1"
    assert.equal(splitStatements(sql, sqliteDialect).length, 2)
  })
})

describe("what a statement does", () => {
  const cases: [sql: string, kind: string, writes: boolean, risks: string[]][] = [
    ["SELECT 1", "select", false, []],
    ["VALUES (1)", "select", false, []],
    ["WITH a AS (SELECT 1) SELECT * FROM a", "select", false, []],
    ["INSERT INTO a VALUES (1)", "insert", true, []],
    ["INSERT OR IGNORE INTO a VALUES (1)", "insert", true, []],
    ["INSERT OR REPLACE INTO a VALUES (1)", "insert", true, ["replace"]],
    ["REPLACE INTO a VALUES (1)", "insert", true, ["replace"]],
    ["WITH replace AS (SELECT 1) REPLACE INTO a SELECT * FROM b", "insert", true, ["replace"]],
    ["SELECT replace(a, 'b', 'c') FROM d", "select", false, []],
    ["UPDATE a SET b = 1 WHERE c", "update", true, []],
    ["UPDATE a SET b = (SELECT 1 WHERE c)", "update", true, ["update-without-where"]],
    ["UPDATE OR REPLACE a SET b = 1 WHERE c", "update", true, ["replace"]],
    ["UPDATE OR REPLACE a SET b = 1", "update", true, ["update-without-where", "replace"]],
    ["DELETE FROM a", "delete", true, ["delete-without-where"]],
    ["WITH b(c) AS (SELECT 1 WHERE 1) DELETE FROM a", "delete", true, ["delete-without-where"]],
    ["CREATE TABLE a(b)", "ddl", true, []],
    ["CREATE TRIGGER a AFTER INSERT ON b BEGIN DELETE FROM c; END", "ddl", true, []],
    ["DROP INDEX a", "ddl", true, ["drop"]],
    ["ALTER TABLE a DROP COLUMN b", "ddl", true, ["drop"]],
    ["ALTER TABLE a DROP b", "ddl", true, ["drop"]],
    ["ALTER TABLE a DROP CONSTRAINT b", "ddl", true, []],
    ["ALTER TABLE a RENAME TO b", "ddl", true, []],
    ["BEGIN IMMEDIATE", "transaction", false, []],
    ["SAVEPOINT a", "transaction", false, []],
    ["ATTACH 'other.db' AS other", "other", true, []],
    ["DETACH other", "other", false, []],
    ["VACUUM", "other", true, []],
    ["VACUUM INTO 'copy.db'", "other", true, []],
    ["ANALYZE", "other", true, []],
    ["REINDEX a", "other", true, []],
    ["EXPLAIN DELETE FROM a", "other", false, []],
    ["EXPLAIN QUERY PLAN DELETE FROM a", "other", false, []],
    ["PRAGMA table_info(orders)", "other", false, []],
    ["PRAGMA main.table_info = orders", "other", false, []],
    ["PRAGMA journal_mode", "other", false, []],
    ["PRAGMA schema_version", "other", false, []],
    ["PRAGMA foreign_keys = ON", "set", false, []],
    ["PRAGMA synchronous = NORMAL", "set", false, []],
    ["PRAGMA synchronous = OFF", "set", false, ["damage"]],
    ["PRAGMA main.synchronous(0)", "set", false, ["damage"]],
    ["PRAGMA synchronous = +0", "set", false, ["damage"]],
    ["PRAGMA writable_schema = 1", "set", false, ["damage"]],
    ["PRAGMA writable_schema = OFF", "set", false, []],
    ["PRAGMA writable_schema = RESET", "set", false, []],
    ["PRAGMA user_version = 3", "other", true, []],
    ["PRAGMA journal_mode = WAL", "other", true, []],
    ["PRAGMA journal_mode = 'off'", "other", true, ["damage"]],
    ['PRAGMA [main]."journal_mode" = mem', "other", true, ["damage"]],
    ["PRAGMA schema_version = 3", "other", true, ["damage"]],
    ["PRAGMA optimize", "other", true, []],
    ["PRAGMA something_new = 1", "other", true, []],
    ["EXPLAIN PRAGMA writable_schema = 1", "set", false, ["damage"]],
    ["EXPLAIN QUERY PLAN PRAGMA journal_mode = OFF", "other", true, ["damage"]],
  ]
  for (const [sql, kind, writes, risks] of cases) {
    test(sql, () => {
      const [found, other] = splitStatements(sql, sqliteDialect)
      assert.equal(other, undefined)
      assert.deepEqual(
        [found?.kind, found?.writes, found?.risks, found?.wrappable],
        [kind, writes, risks, kind === "select"],
      )
    })
  }

  test("the user is told what can be lost before it runs", () => {
    const said = (sql: string) => describeRisks(splitStatements(sql, sqliteDialect)).split("\n")[1]
    assert.equal(
      said("REPLACE INTO a VALUES (1)"),
      "It deletes the rows that have the same key as those it writes.",
    )
    const damaged = "With this setting, the database can be damaged."
    assert.equal(said("PRAGMA journal_mode = OFF"), damaged)
  })

  test("SQLite applies a setting behind EXPLAIN", () => {
    const setup = "PRAGMA foreign_keys = 1; EXPLAIN PRAGMA foreign_keys = 0"
    assert.equal(answerOf("PRAGMA foreign_keys", setup), 0)
  })

  test("no pragma without a value, but those that are commands, writes", () => {
    for (const name of completionWords.following.get("pragma") ?? []) {
      const [found] = splitStatements(`PRAGMA ${name}`, sqliteDialect)
      const isCommand = ["optimize", "wal_checkpoint", "incremental_vacuum"].includes(name)
      assert.equal(found?.writes, isCommand, name)
    }
  })
})

describe("parameters", () => {
  test("take a number, and a name that is used twice is sent once", () => {
    const sql = "a = :since AND b = @status OR c < $since LIMIT:n"
    const bound = bindNamedParameters(sql, sqliteDialect)
    assert.equal(bound.sql, "a = ?1 AND b = ?2 OR c < ?1 LIMIT ?3")
    assert.deepEqual(bound.names, ["since", "status", "n"])
    assert.deepEqual(namedParameters(sql, sqliteDialect), ["since", "status", "n"])
  })

  test("come after the numbers that were typed", () => {
    const bound = bindNamedParameters("SELECT ?, ?4, ?, :a", sqliteDialect)
    assert.equal(bound.sql, "SELECT ?, ?4, ?, ?6")
    assert.equal(bound.positional, 5)
    assert.equal(answerOf("SELECT ?1 || ?2 || ?1", "", "a", "b"), "aba")
  })
})

describe("names and values are written so that SQLite reads them back", () => {
  test("names", () => {
    for (const name of ["Orders", "my table", 'a"b', "a]b", "order", "1st", "é", "key", "END"]) {
      const quoted = quoteIdentifier(name)
      const setup = `CREATE TABLE ${quoted}(${quoted}); INSERT INTO ${quoted} VALUES (42)`
      assert.equal(answerOf(`SELECT ${quoted} FROM ${quoted}`, setup), 42)
      assert.equal(answerOf("SELECT name FROM sqlite_schema", setup), name)
    }
    assert.equal(quoteIdentifier("Orders"), "Orders")
    assert.equal(quoteIdentifier("Order"), '"Order"')
    const relation = { schema: "main", name: "order" }
    assert.equal(sqliteDialect.relationName(relation), 'main."order"')
  })

  const { any, integer, real, text, blob, numeric } = typeNumbers
  const values: [value: string, type: number, written: string, storage: string][] = [
    ["42", integer, "42", "integer"],
    ["-9223372036854775808", integer, "-9223372036854775808", "integer"],
    ["9223372036854775808", integer, "'9223372036854775808'", "text"],
    ["007", integer, "'007'", "text"],
    ["3", real, "3.0", "real"],
    ["-0.5", real, "-0.5", "real"],
    ["1e+300", real, "1e+300", "real"],
    ["Infinity", real, "9e999", "real"],
    ["-Infinity", real, "-9e999", "real"],
    ["1.5", numeric, "1.5", "real"],
    // Not as SQLite gives a number back: the column converts it, as it does a parameter.
    ["1.50", numeric, "'1.50'", "text"],
    ["2026-12-31", numeric, "'2026-12-31'", "text"],
    ["it's", text, "'it''s'", "text"],
    ["42", text, "'42'", "text"],
    ["a\0b'", text, "('a' || char(0) || 'b''')", "text"],
    ["\\x00ff", blob, "X'00ff'", "blob"],
    ["\\x", blob, "X''", "blob"],
    ["\\x0", blob, "'\\x0'", "text"],
    ["\\x00ff", text, "'\\x00ff'", "text"],
    ["42", any, "42", "integer"],
    ["042", any, "'042'", "text"],
    ["42", any + heldOtherwise, "'42'", "text"],
    ["\\x00ff", text + heldOtherwise, "X'00ff'", "blob"],
  ]
  for (const [value, type, written, storage] of values) {
    test(`${JSON.stringify(value)} of type ${type}`, () => {
      for (const use of ["condition", "change", "export"] as const) {
        assert.equal(sqliteDialect.literal(value, type, use), written)
      }
      assert.equal(answerOf(`SELECT typeof(${written})`), storage)
      if (storage === "text") assert.equal(answerOf(`SELECT ${written}`), value)
    })
  }

  test("NULL, a row of defaults, and a text that is cut", () => {
    assert.equal(sqliteDialect.literal(null, 1, "change"), "NULL")
    const insert = `INSERT INTO t ${sqliteDialect.defaultRow}`
    assert.equal(answerOf("SELECT a FROM t", `CREATE TABLE t(a DEFAULT 7); ${insert}`), 7)
    assert.equal(answerOf(`SELECT ${sqliteDialect.asText("1234", 2)}`), "12")
    assert.equal(answerOf(`SELECT typeof(${sqliteDialect.asText("1234", null)})`), "text")
  })

  test("a pattern, whatever the case", () => {
    const matches = (value: string, pattern: string) =>
      answerOf(`SELECT ${sqliteDialect.matches(`'${value}'`, "?1")}`, "", pattern)
    assert.equal(matches("Lovelace", "love%"), 1)
    assert.equal(matches("50%", "50\\%"), 1)
    assert.equal(matches("500", "50\\%"), 0)
  })
})

describe("a filter and a sort", () => {
  const sql = "SELECT * FROM main.orders"

  test("are written, read back and removed", () => {
    const filtered = addCondition(
      sql,
      { kind: "column", column: "order", operator: "<>", values: ["-1"], typeOid: 1 },
      sqliteDialect,
    )
    assert.equal(filtered, `${sql}\nWHERE "order" <> -1`)
    const sorted = addSort(
      filtered,
      { kind: "column", column: "Total", descending: true, nulls: "last" },
      sqliteDialect,
    )
    assert.equal(sorted, `${filtered}\nORDER BY Total DESC NULLS LAST`)
    assert.equal(clearFilters(sorted, sqliteDialect), sql)
  })

  test("are read with the quotes and the operators of SQLite", () => {
    const typed = "SELECT * FROM [my orders] WHERE [a b]!=-1 AND `c``d` = 'x' ORDER BY [a b]"
    assert.deepEqual(readFilters(typed, sqliteDialect), {
      conditions: [
        { kind: "column", column: "a b", operator: "<>", values: ["-1"] },
        { kind: "column", column: "c`d", operator: "=", values: ["x"] },
      ],
      sorts: [{ kind: "column", column: "a b", descending: false }],
    })
    assert.deepEqual(relationsRead(typed, sqliteDialect), [["my orders"]])
  })
})

describe("the completion", () => {
  const database = createShopDatabase()
  const columns = (...names: string[]) => names.map((name) => fakeColumn(name, "text"))
  database.tables.push(
    fakeTable({ oid: 17000, name: "Track", columns: columns("TrackId", "Name"), rows: [] }),
    fakeTable({ oid: 17001, name: "Album", columns: columns("AlbumId", "name"), rows: [] }),
  )
  const catalog = database.snapshot()

  /** What is suggested at the `|` of the text. */
  function suggest(marked: string, kind: SuggestionKind): string[] {
    const cursor = marked.indexOf("|")
    return complete(marked.replace("|", ""), cursor, catalog, sqliteDialect)
      .suggestions.filter((suggestion) => suggestion.kind === kind)
      .map(({ text }) => text)
  }

  test("finds a table whatever the case of its name", () => {
    for (const name of ["Track", "track", '"TRACK"', "[track]", "public.TRACK"]) {
      assert.deepEqual(suggest(`SELECT | FROM ${name}`, "column"), ["TrackId", "Name"], name)
    }
    assert.deepEqual(suggest("SELECT track.| FROM Track", "column"), ["TrackId", "Name"])
    assert.deepEqual(suggest("SELECT T.| FROM Track AS t", "column"), ["TrackId", "Name"])
    assert.deepEqual(suggest("SELECT * FROM Public.Tra|", "relation"), ["Track"])
  })

  test("qualifies and joins columns whose names only differ by their case", () => {
    const both = suggest("SELECT nam| FROM Track JOIN Album", "column")
    assert.deepEqual(both, ["Track.Name", "Album.name"])
    assert.deepEqual(suggest("SELECT 1 FROM Track JOIN Album USING (|", "column"), ["name"])
    assert.deepEqual(suggest("INSERT INTO Track (NAME, |", "column"), ["TrackId"])
  })

  test("closes the quote that is typed", () => {
    assert.deepEqual(suggest("SELECT * FROM [Tra|", "relation"), ["[Track]"])
    assert.deepEqual(suggest("SELECT * FROM `Tra|", "relation"), ["`Track`"])
  })

  test("offers the statements, the settings and EXPLAIN QUERY PLAN", () => {
    assert.deepEqual(suggest("PRAG|", "keyword"), ["PRAGMA"])
    assert.deepEqual(suggest("PRAGMA journal_m|", "keyword"), ["journal_mode"])
    assert.ok(suggest("EXPLAIN |", "keyword").includes("QUERY PLAN"))
    assert.ok(suggest("EXPLAIN QUERY PLAN |", "keyword").includes("SELECT"))
    assert.ok(suggest("INSERT |", "keyword").includes("OR REPLACE INTO"))
  })

  test("does not offer DEFAULT as a value, which SQLite refuses", () => {
    assert.throws(() => answerOf("INSERT INTO t VALUES (DEFAULT)", "CREATE TABLE t(a)"))
    assert.ok(!suggest("INSERT INTO Track VALUES (|", "keyword").includes("DEFAULT"))
    assert.ok(!suggest("UPDATE Track SET Name = |", "keyword").includes("DEFAULT"))
  })
})

describe("the formatter", () => {
  const cases: [name: string, sql: string, formatted: string][] = [
    [
      "lays out the ways to insert that replace rows",
      "insert or replace into t(a) values(1) returning a; replace into [my t](a) select replace(b,'c','d') from e",
      "INSERT OR REPLACE INTO t (a)\nVALUES (1)\nRETURNING a;\nREPLACE INTO [my t] (a)\nSELECT REPLACE(b, 'c', 'd')\nFROM e",
    ],
    [
      "keeps a sign apart from the operator before it",
      "select a!=-1, b||-c, ~d, e->>'f' from t where @g=$h",
      "SELECT a != -1, b || -c, ~d, e ->> 'f'\nFROM t\nWHERE @g = $h",
    ],
    [
      "keeps the names that are keywords elsewhere",
      "select key, action as first from query",
      "SELECT key, action AS first\nFROM query",
    ],
  ]
  for (const [name, sql, formatted] of cases) {
    test(name, () => assert.equal(formatSql(sql, sqliteDialect), formatted))
  }

  test("does not change what a trigger does", () => {
    const sql =
      "create trigger a after insert on b begin update b set c=case when 1 then 2 end; delete from d; end; select 1"
    const formatted = formatSql(sql, sqliteDialect)
    assert.equal(splitStatements(formatted, sqliteDialect).length, 2)
    assert.equal(formatSql(formatted, sqliteDialect), formatted)
    const words = (text: string) =>
      tokenize(text.toLowerCase(), sqliteDialect).filter(({ kind }) => kind !== "whitespace")
    assert.deepEqual(
      words(formatted).map(({ text }) => text),
      words(sql).map(({ text }) => text),
    )
  })
})

test("the history keeps no key of an encrypted file", () => {
  const secrets = ["PRAGMA key = 'a'", "PRAGMA rekey('a')", "ATTACH 'b.db' AS b KEY 'a'"]
  for (const sql of secrets) assert.ok(hasPassword(sql, sqliteDialect), sql)
  const others = ["SELECT * FROM a WHERE key = 'b'", "SELECT 1 FROM a WHERE b AND a.key = 'b'"]
  for (const sql of others) assert.ok(!hasPassword(sql, sqliteDialect), sql)
})
