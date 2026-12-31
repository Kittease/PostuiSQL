import assert from "node:assert/strict"
import { describe, test } from "node:test"
import type { StatementKind, StatementRisk } from "../core/dialect.ts"
import { splitStatements, statementAt } from "../engines/postgresql/sql.ts"

const atomic = `CREATE FUNCTION f(a int) RETURNS int BEGIN ATOMIC
  SELECT CASE WHEN a > 0 THEN 1 END AS end;
  SELECT 2;
END`

describe("splitStatements", () => {
  const cases: [name: string, sql: string, texts: string[]][] = [
    ["nothing", "", []],
    ["only spaces, comments and semicolons", " ;; -- a;\n /* b; */ ; ", []],
    ["one statement without a semicolon", "SELECT 1", ["SELECT 1"]],
    ["two statements", "SELECT 1; SELECT 2;", ["SELECT 1", "SELECT 2"]],
    ["the last one without a semicolon", "SELECT 1;SELECT 2", ["SELECT 1", "SELECT 2"]],
    ["a string", "SELECT 'a;''b;'; SELECT 2", ["SELECT 'a;''b;'", "SELECT 2"]],
    ["an escape string", "SELECT E'\\';'; SELECT 2", ["SELECT E'\\';'", "SELECT 2"]],
    ["a quoted name", 'SELECT "a;b"; SELECT 2', ['SELECT "a;b"', "SELECT 2"]],
    ["a line comment", "SELECT 1 -- a;b\n+ 1; SELECT 2", ["SELECT 1 -- a;b\n+ 1", "SELECT 2"]],
    [
      "a nested comment",
      "SELECT /* a; /* b; */ c; */ 1; SELECT 2",
      ["SELECT /* a; /* b; */ c; */ 1", "SELECT 2"],
    ],
    ["a dollar quote", "DO $$ BEGIN a; END $$; SELECT 2", ["DO $$ BEGIN a; END $$", "SELECT 2"]],
    ["a tagged dollar quote", "DO $x$ a; $$ b; $x$; SELECT 2", ["DO $x$ a; $$ b; $x$", "SELECT 2"]],
    [
      "an unterminated string",
      "SELECT 1; SELECT 'a; SELECT 2",
      ["SELECT 1", "SELECT 'a; SELECT 2"],
    ],
    ["comments around", "-- a\nSELECT 1 -- b\n; /* c */", ["SELECT 1"]],
    ["a missing parenthesis", "SELECT (1; SELECT 2", ["SELECT (1", "SELECT 2"]],
    ["BEGIN as a transaction", "BEGIN; SELECT 1; END;", ["BEGIN", "SELECT 1", "END"]],
    ["a function body in SQL", `${atomic}; SELECT 3`, [atomic, "SELECT 3"]],
    [
      "a replaced procedure with a body in SQL",
      "CREATE OR REPLACE PROCEDURE p() BEGIN ATOMIC DELETE FROM t; END; SELECT 3",
      ["CREATE OR REPLACE PROCEDURE p() BEGIN ATOMIC DELETE FROM t; END", "SELECT 3"],
    ],
    [
      "a rule with several commands",
      "CREATE RULE r AS ON INSERT TO t DO ALSO (SELECT 1; SELECT 2); SELECT 3",
      ["CREATE RULE r AS ON INSERT TO t DO ALSO (SELECT 1; SELECT 2)", "SELECT 3"],
    ],
  ]
  for (const [name, sql, texts] of cases) {
    test(name, () => {
      const statements = splitStatements(sql)
      assert.deepEqual(
        statements.map((statement) => statement.text),
        texts,
      )
      for (const statement of statements) {
        assert.equal(sql.slice(statement.start, statement.end), statement.text)
      }
    })
  }

  test("gives the offsets, with and without the semicolon", () => {
    const [first, second] = splitStatements(" SELECT 1 ; SELECT 2 ")
    assert.deepEqual([first?.start, first?.end, first?.stop], [1, 9, 11])
    assert.deepEqual([second?.start, second?.end, second?.stop], [12, 20, 20])
  })
})

describe("statementAt", () => {
  // `|` is the cursor.
  const cases: [name: string, sql: string, text: string | undefined][] = [
    ["nothing to run", " -- a|\n", undefined],
    ["on the first character", "SELECT 1; |SELECT 2", "SELECT 2"],
    ["inside", "SELECT 1; SEL|ECT 2; SELECT 3", "SELECT 2"],
    ["on the semicolon", "SELECT 1|; SELECT 2", "SELECT 1"],
    ["on a semicolon on its own line", "SELECT 1\n|;\nSELECT 2", "SELECT 1"],
    ["after the semicolon on the same line", "SELECT 1; -- a|\nSELECT 2", "SELECT 1"],
    ["right after the semicolon, where the next one starts", "SELECT 1;|SELECT 2", "SELECT 2"],
    ["on a comment before the next one", "SELECT 1;\n-- a|\nSELECT 2", "SELECT 2"],
    ["before the first one", "|\n-- a\nSELECT 1; SELECT 2", "SELECT 1"],
    ["after the last one", "SELECT 1; SELECT 2;\n\n|", "SELECT 2"],
    ["in a semicolon inside a string", "SELECT 'a;|b'; SELECT 2", "SELECT 'a;b'"],
  ]
  for (const [name, marked, text] of cases) {
    test(name, () => {
      const offset = marked.indexOf("|")
      const sql = marked.replace("|", "")
      assert.equal(statementAt(sql, offset)?.text, text)
    })
  }
})

describe("classification", () => {
  /** `wrap` and `write` stand for the fields that are true. */
  type Flag = "wrap" | "write"
  const cases: [sql: string, kind: StatementKind, flags: Flag[], risks?: StatementRisk[]][] = [
    // Queries.
    ["SELECT 1", "select", ["wrap"]],
    ["select * from t where a = :a order by 1 limit 5", "select", ["wrap"]],
    ["VALUES (1), (2)", "select", ["wrap"]],
    ["TABLE t", "select", ["wrap"]],
    ["(SELECT 1) UNION ALL (SELECT 2) LIMIT 1", "select", ["wrap"]],
    [
      "WITH a AS (SELECT 1), b(x) AS MATERIALIZED (SELECT 2) SELECT * FROM a, b",
      "select",
      ["wrap"],
    ],
    ["WITH delete AS (SELECT 1) SELECT * FROM delete", "select", ["wrap"]],
    ["WITH recursive AS (SELECT 1) SELECT * FROM recursive", "select", ["wrap"]],
    [
      `WITH RECURSIVE r(id, p) AS (SELECT 1, 2 UNION ALL SELECT id + 1, p FROM r)
       SEARCH DEPTH FIRST BY id, p SET o CYCLE id, p SET c USING path, d AS (SELECT 1) SELECT * FROM r`,
      "select",
      ["wrap"],
    ],
    ["SELECT 1 AS into, 2 AS for, t.into, 'FOR UPDATE' FROM t -- INTO", "select", ["wrap"]],
    ['SELECT "into", substring(a for 2) FROM "delete"', "select", ["wrap"]],
    // Queries that write or lock.
    ["SELECT * INTO copy FROM t", "select", ["write"]],
    ["SELECT * FROM t FOR UPDATE", "select", ["write"]],
    ["SELECT * FROM t FOR NO KEY UPDATE SKIP LOCKED", "select", ["write"]],
    ["SELECT * FROM (SELECT * FROM t FOR KEY SHARE) q", "select", ["write"]],
    ["WITH a AS (SELECT * FROM t FOR SHARE) SELECT * FROM a", "select", ["write"]],
    ["WITH x AS (DELETE FROM t WHERE a = 1 RETURNING *) SELECT * FROM x", "select", ["write"]],
    [
      "WITH x AS (DELETE FROM t RETURNING *) SELECT * FROM x WHERE a = 1",
      "select",
      ["write"],
      ["delete-without-where"],
    ],
    [
      "((WITH a AS (SELECT 1), x AS NOT MATERIALIZED (UPDATE t SET a = 1 RETURNING *) TABLE x)) LIMIT 1",
      "select",
      ["write"],
      ["update-without-where"],
    ],
    ["WITH x AS (INSERT INTO t VALUES (1) RETURNING *) SELECT * FROM x", "select", ["write"]],
    // Queries that cannot be wrapped as they are not complete.
    ["SELECT 1) AS a, (SELECT 2", "select", []],
    ["SELECT (1", "select", []],
    ["SELECT 'a", "select", []],
    // Changes.
    ["INSERT INTO t SELECT * FROM u", "insert", ["write"]],
    ["INSERT INTO t VALUES (1) ON CONFLICT (id) DO UPDATE SET a = 1", "insert", ["write"]],
    ["WITH a AS (SELECT 1) INSERT INTO t TABLE a", "insert", ["write"]],
    ["UPDATE t SET a = 1 WHERE id = 1", "update", ["write"]],
    ["UPDATE t SET a = 1", "update", ["write"], ["update-without-where"]],
    [
      "UPDATE t SET a = (SELECT b FROM u WHERE u.id = 1)",
      "update",
      ["write"],
      ["update-without-where"],
    ],
    ["DELETE FROM t WHERE a = 1", "delete", ["write"]],
    ["delete from t", "delete", ["write"], ["delete-without-where"]],
    ["DELETE FROM t -- WHERE a = 1", "delete", ["write"], ["delete-without-where"]],
    ["DELETE FROM t RETURNING t.where, a AS where", "delete", ["write"], ["delete-without-where"]],
    [
      "WITH a AS (SELECT 1 WHERE true) DELETE FROM t USING a",
      "delete",
      ["write"],
      ["delete-without-where"],
    ],
    [
      "WITH a AS (DELETE FROM t RETURNING *), b AS (DELETE FROM u RETURNING *) UPDATE v SET a = 1",
      "update",
      ["write"],
      ["delete-without-where", "update-without-where"],
    ],
    ["MERGE INTO t USING u ON true WHEN MATCHED THEN DELETE", "other", ["write"]],
    // Schema.
    ["CREATE TABLE t (id int REFERENCES u ON DELETE CASCADE)", "ddl", ["write"]],
    ["CREATE TABLE t AS SELECT 1", "ddl", ["write"]],
    [
      "CREATE TEMP TABLE old AS WITH x AS (DELETE FROM t RETURNING *) SELECT * FROM x",
      "ddl",
      ["write"],
      ["delete-without-where"],
    ],
    ["DROP TABLE t", "ddl", ["write"], ["drop"]],
    ["TRUNCATE t, u", "ddl", ["write"], ["truncate"]],
    ["ALTER TABLE t ADD COLUMN a int", "ddl", ["write"]],
    ["ALTER TABLE t ALTER a DROP NOT NULL, DROP CONSTRAINT c", "ddl", ["write"]],
    ["ALTER TABLE t ADD b int, DROP COLUMN a", "ddl", ["write"], ["drop"]],
    ["ALTER FOREIGN TABLE t OPTIONS (DROP a)", "ddl", ["write"]],
    ["ALTER FOREIGN TABLE t DROP IF EXISTS a", "ddl", ["write"], ["drop"]],
    ["ALTER PUBLICATION p DROP TABLE t", "ddl", ["write"]],
    ["GRANT DELETE ON t TO joe", "ddl", ["write"]],
    ["REFRESH MATERIALIZED VIEW v", "ddl", ["write"]],
    ["COMMENT ON TABLE t IS 'DROP'", "ddl", ["write"]],
    // Transactions and settings.
    ["BEGIN READ WRITE", "transaction", []],
    ["START TRANSACTION", "transaction", []],
    ["COMMIT", "transaction", []],
    ["END", "transaction", []],
    ["ROLLBACK TO SAVEPOINT a", "transaction", []],
    ["SAVEPOINT a", "transaction", []],
    ["RELEASE a", "transaction", []],
    ["PREPARE TRANSACTION 'a'", "transaction", []],
    ["SET search_path = a", "set", []],
    ["SET TRANSACTION READ WRITE", "set", []],
    ["RESET ALL", "set", []],
    // The rest.
    ["EXPLAIN DELETE FROM t", "other", []],
    ["EXPLAIN (ANALYZE off, BUFFERS) DELETE FROM t", "other", []],
    ["EXPLAIN (SELECT 1)", "other", []],
    ["EXPLAIN ANALYZE SELECT 1", "other", []],
    ["EXPLAIN ANALYZE VERBOSE DELETE FROM t", "other", ["write"], ["delete-without-where"]],
    ["EXPLAIN (BUFFERS, ANALYZE) UPDATE t SET a = 1 WHERE a = 2", "other", ["write"]],
    ["COPY t TO STDOUT", "other", []],
    ["COPY t (a) FROM STDIN", "other", ["write"]],
    ["COPY (SELECT * FROM t) TO STDOUT", "other", []],
    ["COPY (DELETE FROM t RETURNING *) TO STDOUT", "other", ["write"], ["delete-without-where"]],
    ["DECLARE c CURSOR FOR SELECT * FROM t", "other", []],
    ["DECLARE c CURSOR FOR SELECT * FROM t FOR UPDATE", "other", ["write"]],
    ["PREPARE p AS DELETE FROM t", "other", []],
    ["PREPARE transaction AS SELECT 1", "other", []],
    ["SHOW search_path", "other", []],
    ["DO $$ BEGIN DELETE FROM t; END $$", "other", []],
    ["\\d orders", "other", []],
    ["(", "other", []],
    ["WITH", "other", []],
  ]
  for (const [sql, kind, flags, risks = []] of cases) {
    test(sql, () => {
      const statements = splitStatements(sql)
      assert.equal(statements.length, 1)
      const [{ wrappable, writes, ...found }] = statements as [(typeof statements)[0]]
      assert.deepEqual(
        { kind: found.kind, wrappable, writes, risks: found.risks },
        { kind, wrappable: flags.includes("wrap"), writes: flags.includes("write"), risks },
      )
    })
  }

  test("reports a repeated risk once", () => {
    const [statement] = splitStatements(
      "WITH a AS (DELETE FROM t RETURNING *), b AS (DELETE FROM u RETURNING *) SELECT 1",
    )
    assert.deepEqual(statement?.risks, ["delete-without-where"])
  })

  test("reads each statement of a text on its own", () => {
    const kinds = splitStatements("BEGIN; UPDATE t SET a = 1; SELECT 1; COMMIT").map(
      (statement) => [statement.kind, statement.risks.length],
    )
    assert.deepEqual(kinds, [
      ["transaction", 0],
      ["update", 1],
      ["select", 0],
      ["transaction", 0],
    ])
  })
})
