import assert from "node:assert/strict"
import { test } from "node:test"
import { ServerError, type ServerProblem } from "../../core/index.ts"
import { MysqlError } from "./errors.ts"

test("an error says what it means, from its number and then from its state", () => {
  const cases: [number, string, ServerProblem][] = [
    [1045, "28000", "wrong-password"],
    [1698, "28000", "login"],
    [3118, "HY000", "login"],
    [1044, "42000", "permission"],
    [1142, "42000", "permission"],
    [1095, "HY000", "permission"],
    [1979, "HY000", "permission"],
    [1792, "25006", "read-only"],
    [1399, "25006", "read-only"],
    [1399, "XAE07", "other"],
    [1317, "70100", "cancelled"],
    [1969, "70100", "cancelled"],
    [3024, "HY000", "cancelled"],
    [1205, "HY000", "locked"],
    [1062, "23000", "constraint"],
    [1451, "23000", "constraint"],
    [3819, "HY000", "constraint"],
    [4025, "23000", "constraint"],
    [1406, "22001", "value"],
    [1366, "HY000", "value"],
    [1064, "42000", "other"],
    [1130, "", "login"],
    [2000, "", "other"],
  ]
  for (const [number, state, problem] of cases) {
    const error = new MysqlError(number, state, "No.")
    assert.equal(error.problem, problem, String(number))
    assert.equal(error.code, String(number))
  }
})

test("an error is one of a server, and never says where it is", () => {
  const error = new MysqlError(1064, "42000", "You have an error in your SQL syntax")
  assert.ok(error instanceof ServerError)
  assert.equal(error.position, null)
  assert.equal(error.sqlState, "42000")
  assert.equal(String(error), "MysqlError: You have an error in your SQL syntax")
})
