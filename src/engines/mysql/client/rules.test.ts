import assert from "node:assert/strict"
import { test } from "node:test"
import { RefusedError } from "../../../core/index.ts"
import { type Statement, splitStatements } from "../../../sql/statements.ts"
import { mariadbDialect } from "../../mariadb/dialect.ts"
import { mysqlDialect } from "../dialect.ts"
import { checkRules, mayWrite, type RunnerRules, verbOf } from "./rules.ts"

function parse(sql: string): Statement {
  const [statement] = splitStatements(sql, mysqlDialect)
  assert.ok(statement !== undefined, sql)
  return statement
}

/** What the rules say of a text: `goes on`, or the start of the refusal. */
function verdict(sql: string, rules: RunnerRules): string {
  try {
    checkRules(parse(sql), rules)
    return "goes on"
  } catch (error) {
    assert.ok(error instanceof RefusedError, String(error))
    return error.message
  }
}

const inside: RunnerRules = { inTransaction: true, readOnly: false }
const reading: RunnerRules = { inTransaction: true, readOnly: true }

test("outside of a transaction of ours, everything goes on", () => {
  for (const sql of ["BEGIN", "CREATE TABLE t (a INT)", "CALL p()", "SET autocommit = 0"]) {
    assert.equal(verdict(sql, { inTransaction: false, readOnly: false }), "goes on")
  }
})

test("what commits is refused in a transaction", () => {
  const refused = [
    ...["CREATE TABLE t (a INT)", "drop view v", "ALTER TABLE t ADD b INT", "TRUNCATE t"],
    ...["LOCK TABLES t READ", "UNLOCK TABLES", "FLUSH TABLES", "ANALYZE TABLE t"],
    ...["ANALYZE LOCAL TABLES t", "OPTIMIZE TABLE t", "SET autocommit = 1"],
    ...["SET @@session.autocommit=ON", "/*!50000 CREATE TABLE t (a INT) */"],
  ]
  for (const sql of refused) {
    assert.match(verdict(sql, inside), /is refused here: it would commit/, sql)
  }
  for (const sql of ["COMMIT", "ROLLBACK", "SAVEPOINT a", "START TRANSACTION"]) {
    assert.match(verdict(sql, inside), /already run in one transaction/, sql)
  }
  const accepted = [
    ...["CREATE TEMPORARY TABLE t (a INT)", "DROP TEMPORARY TABLE t", "CALL p()"],
    ...["INSERT INTO t VALUES (1)", "SET @a = 1", "SHOW TABLES", "DO SLEEP(1)"],
    ...["ANALYZE SELECT 1", "EXPLAIN ANALYZE SELECT 1"],
  ]
  for (const sql of accepted) {
    assert.equal(verdict(sql, inside), "goes on", sql)
  }
})

test("a transaction that reads takes nothing that could end it and then write", () => {
  const refused = [
    ...["CALL p()", "EXECUTE s", "PREPARE s FROM 'DELETE FROM t'", "SET GLOBAL a = 1"],
    ...["CREATE TEMPORARY TABLE t (a INT)", "/*!99999 SHOW TABLES */ CALL p()", "HANDLER t OPEN"],
  ]
  for (const sql of refused) {
    assert.match(verdict(sql, reading), /is refused here: it can write/, sql)
  }
  const [compound] = splitStatements("BEGIN NOT ATOMIC COMMIT; END", mariadbDialect)
  assert.ok(compound !== undefined)
  assert.throws(() => checkRules(compound, reading), RefusedError)
  const accepted = [
    ...[
      "SELECT 1",
      "(SELECT 1)",
      "/* a */ SHOW TABLES",
      "DESC t",
      "EXPLAIN SELECT 1",
      "SET @a = 1",
    ],
    // The server refuses these itself.
    ...["INSERT INTO t VALUES (1)", "DELETE FROM t", "REPLACE INTO t VALUES (1)"],
  ]
  for (const sql of accepted) {
    assert.equal(verdict(sql, reading), "goes on", sql)
  }
})

test("a statement says what it is, and whether it can write", () => {
  assert.equal(verbOf(parse("  (select 1)")), "SELECT")
  assert.equal(verbOf(parse("/*!50000 insert into t values (1) */")), "INSERT")
  assert.equal(mayWrite(parse("SELECT SLEEP(1)")), false)
  assert.equal(mayWrite(parse("DO SLEEP(1)")), false)
  assert.equal(mayWrite(parse("INSERT INTO t VALUES (1)")), true)
  assert.equal(mayWrite(parse("CALL p()")), true)
})
