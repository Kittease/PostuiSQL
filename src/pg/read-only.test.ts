import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { RefusedError } from "../core/errors.ts"
import { splitStatements } from "../engines/postgresql/sql.ts"
import { beginReadOnly, checkReadOnly } from "./read-only.ts"

function check(sql: string): void {
  for (const statement of splitStatements(sql)) {
    checkReadOnly(statement)
  }
}

describe("a session that can only read refuses", () => {
  for (const [sql, message] of [
    ["SET default_transaction_read_only = off", /^Changing default_transaction_read_only is/],
    ["set session Default_Transaction_Read_Only to 'off'", /default_transaction_read_only/],
    ['SET LOCAL "transaction_read_only" = off', /^Changing transaction_read_only/],
    ["SET /* a */ transaction_read_only -- b\n = off", /transaction_read_only/],
    ["RESET default_transaction_read_only", /default_transaction_read_only/],
    ["RESET transaction_read_only", /transaction_read_only/],
    ["SET TRANSACTION READ WRITE", /^SET TRANSACTION READ WRITE is refused/],
    ["SET LOCAL TRANSACTION ISOLATION LEVEL SERIALIZABLE, READ WRITE", /READ WRITE/],
    ["BEGIN READ WRITE", /^A transaction that can write is refused/],
    ["begin transaction isolation level serializable read write", /can write/],
    ["START TRANSACTION READ/**/WRITE", /can write/],
    ["SET SESSION CHARACTERISTICS AS TRANSACTION READ WRITE", /SESSION CHARACTERISTICS/],
    ["SET SESSION SESSION CHARACTERISTICS AS TRANSACTION READ WRITE", /SESSION CHARACTERISTICS/],
    ["SET ROLE postuisql", /^Changing the role \(ROLE\)/],
    ["SET SESSION ROLE postuisql", /\(ROLE\)/],
    ["SET role = postuisql", /\(ROLE\)/],
    ['SET "role" TO postuisql', /\(ROLE\)/],
    ["RESET ROLE", /\(ROLE\)/],
    ["SET SESSION AUTHORIZATION postuisql", /\(SESSION AUTHORIZATION\)/],
    ["SET LOCAL SESSION AUTHORIZATION postuisql", /\(SESSION AUTHORIZATION\)/],
    ["SET session_authorization TO postuisql", /\(SESSION AUTHORIZATION\)/],
    ["RESET SESSION AUTHORIZATION", /\(SESSION AUTHORIZATION\)/],
    ['SET U&"r\\006fle" = postuisql', /written with U&/],
    ["PREPARE TRANSACTION 'a'", /^Two-phase commit/],
    ["COMMIT PREPARED 'a'", /^Two-phase commit/],
    ["ROLLBACK PREPARED 'a'", /^Two-phase commit/],
    ["SELECT 1; SET ROLE postuisql; SELECT 2", /\(ROLE\)/],
    ["SELECT ';'; /* ; */ BEGIN READ WRITE; DELETE FROM orders; COMMIT", /can write/],
  ] satisfies [string, RegExp][]) {
    test(sql, () => {
      assert.throws(
        () => check(sql),
        (error) => error instanceof RefusedError && message.test(error.message),
      )
    })
  }
})

describe("a session that can only read sends", () => {
  for (const sql of [
    "SELECT 'SET ROLE a', \"read\" write FROM t -- BEGIN READ WRITE",
    "SET search_path = sales",
    "SET LOCAL statement_timeout TO 100",
    "SET SESSION TIME ZONE 'UTC'",
    "SET my.role = 'a'",
    "SET search_path = role",
    "RESET ALL",
    "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ",
    "SET TRANSACTION READ ONLY",
    "BEGIN; SAVEPOINT a; ROLLBACK TO a; RELEASE a; COMMIT AND CHAIN; ROLLBACK",
    "PREPARE transaction AS SELECT 1",
    // The server refuses these, and says it better.
    "DELETE FROM orders",
    "CREATE TABLE a ()",
    "DO $$ BEGIN SET TRANSACTION READ WRITE; END $$",
    "SELECT set_config('default_transaction_read_only', 'off', false)",
  ]) {
    test(sql, () => check(sql))
  }
})

test("transactions are opened with READ ONLY, and other commands stay as they are", () => {
  const sent = (sql: string) => splitStatements(sql).map(beginReadOnly)
  assert.deepEqual(sent("BEGIN; begin work /* a */; COMMIT; ROLLBACK TO begin"), [
    "BEGIN READ ONLY",
    "begin work READ ONLY",
    "COMMIT",
    "ROLLBACK TO begin",
  ])
  assert.deepEqual(sent("START TRANSACTION ISOLATION LEVEL SERIALIZABLE -- a\n;"), [
    "START TRANSACTION ISOLATION LEVEL SERIALIZABLE READ ONLY",
  ])
})
