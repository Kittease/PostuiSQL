import assert from "node:assert/strict"
import { test } from "node:test"
import { type Dialect, RefusedError } from "../../../core/index.ts"
import { type Statement, splitStatements } from "../../../sql/statements.ts"
import { mariadbDialect } from "../../mariadb/dialect.ts"
import { mysqlDialect } from "../dialect.ts"
import { checkReadOnly, transactionCommandOf } from "./read-only.ts"

const dialects: readonly Dialect[] = [mysqlDialect, mariadbDialect]

function parse(sql: string, dialect: Dialect): Statement {
  const statements = splitStatements(sql, dialect)
  const [statement] = statements
  assert.ok(statement !== undefined && statements.length === 1, sql)
  return statement
}

/** What the guard says of a statement: `goes on`, or the start of its refusal. */
function verdict(sql: string, dialect: Dialect): string {
  try {
    checkReadOnly(parse(sql, dialect), dialect)
    return "goes on"
  } catch (error) {
    assert.ok(error instanceof RefusedError, String(error))
    return error.message.replace(/ is refused here.*$/, "")
  }
}

function refuses(name: string, statements: readonly string[]): void {
  for (const dialect of dialects) {
    for (const sql of statements) {
      assert.equal(verdict(sql, dialect), name, sql)
    }
  }
}

test("XA is refused, which could end the transaction that prevents writing", () => {
  refuses("XA", [
    ...["XA END 'a'", "xa start 'a'", "XA RECOVER", "/* a */ XA /* b */ COMMIT 'a' ONE PHASE"],
    ...["/*!50000 XA END 'a' */", "/*!99999 SELECT */ XA END 'a'", "/*! */ XA END 'a'"],
    "/*!99999 SELECT 1 */ /*!50000 XA */ END 'a'",
  ])
})

test("what changes the settings of the server is refused, however it is written", () => {
  refuses("SET GLOBAL", [
    ...["SET GLOBAL a = 1", "set global transaction read write", "SET @@global.a = 1"],
    ...["SET @@GLOBAL /* a */ . a = 1", "SET @a = 1, GLOBAL b = 2", "SET @a = (1), @@global.b = 2"],
    ...["SET /*!50000 GLOBAL */ a = 1", "SET /*!99999 @a = */ GLOBAL b = 1"],
    ...["SET @a = /*!99999 ( */ 1, GLOBAL b = 2", "/*!50000 SET */ GLOBAL a = 1"],
    "/*!99999 SELECT 1 */ SET GLOBAL a = 1",
  ])
  refuses("SET PERSIST", [
    "SET PERSIST a = 1",
    "SET @@persist.a = 1",
    "SET SESSION a = 1, PERSIST b = 1",
  ])
  refuses("SET PERSIST_ONLY", ["SET PERSIST_ONLY a = 1", "SET @@persist_only.a = 1"])
})

test("what writes a file of the server is refused", () => {
  refuses("INTO OUTFILE", [
    ...["SELECT 1 INTO OUTFILE '/tmp/a'", "SELECT 1 INTO /* a */ outfile '/tmp/a' FROM b"],
    ...[
      "(SELECT 1 INTO OUTFILE '/tmp/a')",
      "WITH a AS (SELECT 1) SELECT * FROM a INTO OUTFILE 'a'",
    ],
    ...["SELECT 1 INTO /*!99999 @a, */ OUTFILE 'a'", "SELECT 1 /*! INTO OUTFILE 'a' */"],
    ...["TABLE a INTO OUTFILE 'a'", "VALUES ROW(1) INTO OUTFILE 'a'"],
    "SELECT 1 INTO /*!99999 a. */ OUTFILE 'a'",
  ])
  refuses("INTO DUMPFILE", [
    ...["SELECT 1 INTO DUMPFILE '/tmp/a'", "SELECT 1 INTO /*!99999 @a, */ DUMPFILE 'a'"],
  ])
})

test("what lifts the setting of the session is refused, before the server does", () => {
  refuses("A transaction that can write", [
    ...["START TRANSACTION READ WRITE", "START TRANSACTION READ ONLY, READ WRITE"],
  ])
  refuses("SET TRANSACTION READ WRITE", [
    ...["SET SESSION TRANSACTION READ WRITE", "SET TRANSACTION READ /* a */ WRITE"],
  ])
  refuses("Changing whether transactions can write", [
    ...["SET transaction_read_only = 0", "SET SESSION tx_read_only = OFF"],
    ...["SET @@session.transaction_read_only := 0", "SET @a = 1, `tx_read_only` = 0"],
  ])
  refuses("SET TRANSACTION", ["SET TRANSACTION ISOLATION LEVEL SERIALIZABLE"])
  refuses("A transaction command with a comment that the server runs", [
    ...["/*!99999 COMMIT */ START SLAVE", "/*!50000 BEGIN */"],
  ])
})

test("what changes the server, or runs what we cannot read, is refused", () => {
  for (const command of [
    ...["BINLOG 'a'", "CHANGE MASTER TO MASTER_HOST = 'a'", "PURGE BINARY LOGS TO 'a'"],
    ...["RESET PERSIST", "RESTART", "SHUTDOWN", "START SLAVE", "START GROUP_REPLICATION"],
    ...["STOP REPLICA", "LOCK INSTANCE FOR BACKUP", "CACHE INDEX a IN b"],
    "/*!99999 SELECT 1 */ START SLAVE",
  ]) {
    const name = command.replace(/^\/\*.*\*\/ /, "").split(" ", 1)[0] ?? ""
    refuses(name, [command])
  }
  refuses("PREPARE", ["PREPARE a FROM 'SELECT 1'", "PREPARE a FROM @b"])
  refuses("EXECUTE", ["EXECUTE a USING @b", "EXECUTE IMMEDIATE 'SELECT 1'"])
  const block = "BEGIN NOT ATOMIC SET GLOBAL a = 1; END"
  assert.equal(verdict(block, mariadbDialect), "BEGIN NOT ATOMIC")
  for (const [sql, name] of [
    ["SET STATEMENT a = 1 FOR SET GLOBAL b = 1", "SET GLOBAL"],
    ["SET STATEMENT a = 1 FOR PREPARE b FROM @c", "PREPARE"],
    ["SET STATEMENT a = 1 FOR /*!50000 XA */ END 'a'", "XA"],
  ]) {
    assert.equal(verdict(sql ?? "", mariadbDialect), name, sql)
  }
})

test("a refusal tells what to do", () => {
  assert.throws(
    () => checkReadOnly(parse("SET GLOBAL a = 1", mysqlDialect), mysqlDialect),
    /^RefusedError: SET GLOBAL is refused here, where statements can only read: it changes the server\. Remove it to run the rest\.$/,
  )
})

test("what reads goes on, and so do the writes that the server refuses itself", () => {
  const accepted = [
    ...[
      "SELECT 1",
      "SELECT xa, start, `reset` FROM t",
      "SELECT 'INTO OUTFILE'",
      "SELECT 1 INTO @a",
    ],
    ...[
      "SELECT @@global.a",
      "SHOW GLOBAL STATUS",
      "SET @a = @@global.b",
      "SELECT a.outfile FROM a",
    ],
    ...["SET @a = CONCAT(@@global.b, @@global.c)", "SET SESSION a = 1, b = 2", "SET NAMES utf8mb4"],
    ...["SET SESSION TRANSACTION ISOLATION LEVEL READ COMMITTED", "SELECT dumpfile FROM a"],
    ...["SELECT @@tx_read_only", "SET @a = 'GLOBAL'", "SET ROLE NONE", "CALL a()", "DO SLEEP(1)"],
    ...["EXPLAIN SELECT 1", "ANALYZE TABLE a", "KILL 5", "USE a", "/*!50000 SELECT */ 1"],
    ...[
      "INSERT INTO a VALUES (1)",
      "DELETE FROM a",
      "DROP TABLE a",
      "LOAD DATA INFILE 'a' INTO TABLE b",
    ],
    ...["UPDATE a SET b = 1", "CREATE EVENT a ON SCHEDULE EVERY 1 DAY DO SELECT 1", "GRANT a TO b"],
    ...["BEGIN", "START TRANSACTION READ ONLY", "COMMIT", "SAVEPOINT a", "ROLLBACK TO a"],
  ]
  refuses("goes on", accepted)
})

test("BEGIN, COMMIT and ROLLBACK are read in all their forms, and the rest is left to the server", () => {
  const read = (sql: string) => {
    const command = transactionCommandOf(parse(sql, mysqlDialect), mysqlDialect)
    if (command === null) {
      return "server"
    }
    return `${command.begins ? "begins" : "ends"}${command.wantsSnapshot ? ", snapshot" : ""}`
  }
  const cases: [string, string][] = [
    ["BEGIN", "begins"],
    ["begin /* a */ work", "begins"],
    ["START TRANSACTION", "begins"],
    ["START TRANSACTION READ ONLY", "begins"],
    ["START TRANSACTION READ ONLY, WITH CONSISTENT SNAPSHOT", "begins, snapshot"],
    ["COMMIT", "ends"],
    ["COMMIT WORK AND NO CHAIN NO RELEASE", "ends"],
    ["ROLLBACK AND CHAIN", "begins"],
    // The server refuses these two, in its transaction, and runs the others.
    ["COMMIT RELEASE", "server"],
    ["START TRANSACTION NOW", "server"],
    ["SAVEPOINT a", "server"],
    ["ROLLBACK TO SAVEPOINT a", "server"],
    ["RELEASE SAVEPOINT a", "server"],
    ["SELECT 1", "server"],
  ]
  for (const [sql, expected] of cases) {
    assert.equal(read(sql), expected, sql)
  }
})
