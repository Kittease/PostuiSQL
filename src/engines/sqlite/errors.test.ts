import assert from "node:assert/strict"
import { test } from "node:test"
import { RefusedError, ServerError } from "../../core/errors.ts"
import { openingError, statementError, stoppedError } from "./errors.ts"

function errorOf(code: number, message: string): ServerError {
  const error = statementError({ reason: "sqlite", code, message }, 5000)
  assert.ok(error instanceof ServerError)
  return error
}

test("a code of SQLite gives its name and the problem it is", () => {
  for (const [code, name, problem] of [
    [1, "SQLITE_ERROR", "other"],
    [5, "SQLITE_BUSY", "other"],
    [8, "SQLITE_READONLY", "read-only"],
    [1032, "SQLITE_READONLY", "read-only"],
    [9, "SQLITE_INTERRUPT", "cancelled"],
    [19, "SQLITE_CONSTRAINT", "constraint"],
    [2067, "SQLITE_CONSTRAINT_UNIQUE", "constraint"],
    [3091, "SQLITE_CONSTRAINT_DATATYPE", "value"],
    [20, "SQLITE_MISMATCH", "value"],
    [23, "SQLITE_AUTH", "permission"],
    [999_936, "SQLITE_ERROR", "other"],
  ] as const) {
    const error = errorOf(code, "message")
    assert.deepEqual([error.code, error.problem], [name, problem], String(code))
  }
})

test("the place of an error is read in its message, when it is sure", () => {
  for (const [message, table, column, constraint] of [
    ["UNIQUE constraint failed: t.name", "t", "name", null],
    ["NOT NULL constraint failed: my table.a b", "my table", "a b", null],
    ["UNIQUE constraint failed: t.a, t.b", "t", null, null],
    ["UNIQUE constraint failed: my.table.a", null, null, null],
    ["UNIQUE constraint failed: index 'lower name'", null, null, "lower name"],
    ["CHECK constraint failed: a > 0\nAND b", null, null, "a > 0\nAND b"],
    ["cannot store TEXT value in INTEGER column s.a", "s", "a", null],
    ["FOREIGN KEY constraint failed", null, null, null],
  ] as const) {
    const error = errorOf(19, message)
    assert.deepEqual(
      [error.message, error.table, error.column, error.constraint],
      [message, table, column, constraint],
    )
  }
})

test("a locked file says how long it was waited for", () => {
  const sentence = (ms: number) =>
    statementError({ reason: "sqlite", code: 5, message: "database is locked" }, ms).message
  assert.match(sentence(5000), /was not done after 5 s\. Try again/)
  assert.match(sentence(200), /was not done after 200 ms\. Try again/)
})

test("what the engine refuses is no error of SQLite", () => {
  const error = statementError({ reason: "refused", code: 0, message: "No." }, 5000)
  assert.ok(error instanceof RefusedError)
  assert.equal(error.message, "No.")
})

test("a file that cannot be opened has a sentence for each reason", () => {
  const sentence = (code: number) =>
    openingError({ reason: "sqlite", code, message: "what SQLite says" }, "a\u001bb.db", 5000)
      .message
  const sentences = [264, 776, 1288, 26, 5, 14].map(sentence)
  // The three ways to leave something to recover share a sentence.
  assert.equal(new Set(sentences).size, 4)
  assert.ok(sentences.every((one) => !one.includes("\u001b")))
  assert.match(sentence(14), /cannot be opened: what SQLite says\.$/)
})

test("a write that only our words call one is read-only, with the code of SQLite", () => {
  const error = statementError({ reason: "read-only", code: 1, message: "No writes" }, 5000)
  assert.ok(error instanceof ServerError)
  assert.deepEqual(
    [error.message, error.code, error.problem],
    ["No writes", "SQLITE_ERROR", "read-only"],
  )
})

test("a file that could not be kept read-only is refused, which is no failure to connect", () => {
  const error = openingError({ reason: "refused", code: 0, message: "No." }, "a.db", 5000)
  assert.ok(error instanceof RefusedError)
  assert.equal(error.message, "No.")
})

test("a statement that was stopped says what was lost", () => {
  const error = stoppedError(null, ["One.", "Two."])
  assert.deepEqual(
    [error.message, error.problem],
    ["The statement was cancelled. One. Two.", "cancelled"],
  )
  assert.match(stoppedError(150, []).message, /time limit of 150 ms\.$/)
})
