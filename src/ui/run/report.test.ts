import assert from "node:assert/strict"
import { describe, test } from "node:test"
import type { Notice } from "../../core/index.ts"
import { mysqlDialect } from "../../engines/mysql/dialect.ts"
import { postgresqlDialect } from "../../engines/postgresql/dialect.ts"
import { splitStatements } from "../../engines/postgresql/sql.ts"
import { splitStatements as splitWith } from "../../sql/statements.ts"
import { writeDuration } from "../duration.ts"
import { committedBy, describeCommits, describeRisks, reportOf, summaryOf } from "./report.ts"
import type { RunFailure, StatementResult } from "./run.state.ts"

function result(
  command: string,
  durationMs = 12,
  notices: readonly Notice[] = [],
): StatementResult {
  return { id: 1, sql: `${command} it`, fields: [], source: null, command, durationMs, notices }
}

const failure: RunFailure = {
  sql: "select",
  number: 1,
  message: "It failed",
  detail: null,
  hint: "Try this",
  outdated: false,
}

const texts = (lines: readonly { text: string }[]) => lines.map(({ text }) => text)

test("durations are in milliseconds, then in seconds", () => {
  assert.deepEqual([0.4, 12.3, 9999, 12_340].map(writeDuration), [
    "0 ms",
    "12 ms",
    "9999 ms",
    "12.3 s",
  ])
})

test("a summary adds up the time of the statements", () => {
  assert.equal(summaryOf([result("UPDATE 3")]), "UPDATE 3 in 12 ms")
  assert.equal(
    summaryOf([result("UPDATE 3"), result("SELECT", 30)]),
    "2 statements in 42 ms. The last one: SELECT",
  )
})

describe("the statements to confirm", () => {
  const cases: readonly [string, RegExp][] = [
    ["delete from orders", /^delete from orders\nIt has no WHERE: it can delete every row\.$/],
    ["update orders\n  set total = 0", /^update orders set total = 0\n.*change every row\.$/],
    ["truncate orders", /\nIt deletes every row\.$/],
    ["drop table orders", /\nIt drops an object of the database, with what is in it\.$/],
  ]
  for (const [sql, expected] of cases) {
    test(sql.replace("\n", " "), () => {
      assert.match(describeRisks(splitStatements(sql)), expected)
    })
  }

  test("a long one is cut, and only the first ones are described", () => {
    const long = `delete from ${"a".repeat(100)};`
    const text = describeRisks(splitStatements(long.repeat(5)))
    assert.equal(text.split("…").length - 1, 3)
    assert.match(text, /\n\nAnd 2 more like these\.$/)
  })
})

describe("the statements that commit the transaction that is open", () => {
  const found = (sql: string, isOpen: boolean, dialect = mysqlDialect) =>
    committedBy(splitWith(sql, dialect), isOpen, dialect).map(({ text }) => text)

  test("are those of the engine, once one is open", () => {
    const sql = "create table a (id int); drop table a"
    assert.deepEqual(found(sql, true), ["create table a (id int)"])
    assert.deepEqual(found(sql, false), [])
    assert.deepEqual(found(`begin; update a set b = 1; ${sql}`, false), ["create table a (id int)"])
    assert.deepEqual(found("start transaction; commit; drop table a", false), [])
    assert.deepEqual(found("rollback to savepoint s; drop table a", true), ["drop table a"])
    assert.deepEqual(found("rollback; drop table a", true), [])
    assert.deepEqual(found("create temporary table a (id int); lock tables a read", true), [
      "lock tables a read",
    ])
  })

  test("are none for PostgreSQL", () => {
    assert.deepEqual(found("drop table a; truncate b", true, postgresqlDialect), [])
  })

  test("are said to be out of reach of ROLLBACK", () => {
    const statements = splitWith("drop table a", mysqlDialect)
    assert.equal(
      describeCommits(statements, mysqlDialect),
      "drop table a\nIt commits the transaction that is open: ROLLBACK will no longer undo what was done before it.",
    )
  })
})

describe("the report", () => {
  test("is empty before the first run", () => {
    assert.deepEqual(
      reportOf({ running: false, buffer: 0, results: [], failure: null, outcome: null }, "idle"),
      [],
    )
  })

  test("quotes the statements only when there are several", () => {
    const one = {
      running: false,
      buffer: 0,
      results: [result("INSERT 0 1")],
      failure: null,
      outcome: null,
    }
    assert.deepEqual(texts(reportOf(one, "idle")), ["INSERT 0 1 · 12 ms"])
    const two = {
      running: false,
      buffer: 0,
      results: [result("BEGIN"), result("SELECT")],
      failure: null,
      outcome: null,
    }
    assert.deepEqual(texts(reportOf(two, "in-transaction")), [
      "A transaction is open. COMMIT keeps its changes, ROLLBACK drops them.",
      "BEGIN · 12 ms · BEGIN it",
      "SELECT · 12 ms · SELECT it",
    ])
  })

  test("a failure at once does not list what the run before did", () => {
    const run = { running: false, buffer: 0, results: [result("SELECT")], failure, outcome: null }
    assert.deepEqual(texts(reportOf(run, "failed")), [
      "It failed",
      "Hint: Try this",
      "An error broke the transaction that is open. Run ROLLBACK to end it.",
    ])
  })

  test("shows the notices, without what would disturb the terminal", () => {
    const notice = {
      severity: "WARNING",
      code: "01000",
      message: "a\x1b[2J",
      detail: "b",
      hint: "c",
    }
    const run = {
      running: false,
      buffer: 0,
      results: [result("DO", 1, [notice])],
      failure: null,
      outcome: null,
    }
    assert.deepEqual(reportOf(run, "idle").at(1), {
      text: "WARNING: a\\x1b[2J · Detail: b · Hint: c",
      tone: "warning",
    })
  })
})
