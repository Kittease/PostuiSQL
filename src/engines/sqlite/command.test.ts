import assert from "node:assert/strict"
import { test } from "node:test"
import {
  changesSession,
  commandOf,
  isTransactionCommand,
  startOfStatement,
  tagOf,
} from "./command.ts"

test("a statement starts after the blanks, the comments and the semicolons", () => {
  for (const [sql, rest] of [
    ["SELECT 1", "SELECT 1"],
    [" ;\n-- one; two\n/* ; */ SELECT 1", "SELECT 1"],
    ["-- only a comment", ""],
    ["/* not closed", ""],
    ["- 1", "- 1"],
    ["", ""],
  ] as const) {
    assert.equal(sql.slice(startOfStatement(sql)), rest)
  }
  assert.equal(startOfStatement("SELECT 1;  SELECT 2", 9), 11)
})

test("the command of a statement is that of its tag", () => {
  for (const [sql, command] of [
    ["select 1", "SELECT"],
    ["VALUES (1)", "SELECT"],
    ["/* x */ insert into t values (1)", "INSERT"],
    ["REPLACE INTO t VALUES (1)", "INSERT"],
    ["UPDATE OR IGNORE t SET a = 1", "UPDATE"],
    ["WITH a AS (SELECT 1) SELECT * FROM a", "SELECT"],
    ["WITH a AS (SELECT 1), replace AS (SELECT 2) DELETE FROM t", "DELETE"],
    ["WITH \"insert\" AS (SELECT ')') REPLACE INTO t SELECT 1", "INSERT"],
    ["CREATE TEMP TABLE IF NOT EXISTS t (a)", "CREATE TABLE"],
    ["CREATE UNIQUE INDEX i ON t (a)", "CREATE INDEX"],
    ["DROP VIEW v", "DROP VIEW"],
    ["END TRANSACTION", "COMMIT"],
    ["PRAGMA foreign_keys", "PRAGMA"],
    ["EXPLAIN QUERY PLAN SELECT 1", "EXPLAIN"],
    ["  ", ""],
  ] as const) {
    assert.equal(commandOf(sql), command, sql)
  }
})

test("a tag counts the rows when the command does", () => {
  assert.equal(tagOf("SELECT", 3), "SELECT 3")
  assert.equal(tagOf("INSERT", 1), "INSERT 0 1")
  assert.equal(tagOf("DELETE", 0), "DELETE 0")
  assert.equal(tagOf("CREATE TABLE", null), "CREATE TABLE")
  assert.equal(tagOf("PRAGMA", 2), "PRAGMA")
})

test("the commands of a transaction are known, END and savepoints included", () => {
  const commands = ["BEGIN", "END", "COMMIT", "ROLLBACK", "SAVEPOINT a", "RELEASE a"]
  assert.deepEqual(
    commands.filter((sql) => !isTransactionCommand(commandOf(sql))),
    [],
  )
  assert.equal(isTransactionCommand("SELECT"), false)
})

test("a statement that leaves something in the session is told from the others", () => {
  const changing = (sql: string) => changesSession(sql, commandOf(sql))
  for (const sql of [
    "ATTACH 'a.db' AS a",
    "PRAGMA foreign_keys = OFF",
    "PRAGMA cache_size(-2000)",
    "CREATE TEMP TABLE t (a)",
    "CREATE TEMPORARY VIEW v AS SELECT 1",
  ]) {
    assert.equal(changing(sql), true, sql)
  }
  for (const sql of ["PRAGMA table_info(t)", "PRAGMA user_version", "CREATE TABLE temp (a)"]) {
    assert.equal(changing(sql), false, sql)
  }
})
