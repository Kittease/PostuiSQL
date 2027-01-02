import assert from "node:assert/strict"
import { test } from "node:test"
import {
  ConnectionError,
  cancelledError,
  isCancelled,
  PgError,
  ServerError,
  type ServerProblem,
  timedOutError,
} from "./index.ts"

test("PgError keeps the fields of the server and sets the others to null", () => {
  const error = new PgError({
    severity: "ERROR",
    code: "42P01",
    message: 'relation "nope" does not exist',
    hint: "Check the name.",
    position: 15,
  })
  assert.ok(error instanceof Error)
  assert.equal(error.name, "PgError")
  assert.equal(error.message, 'relation "nope" does not exist')
  assert.equal(error.code, "42P01")
  assert.equal(error.hint, "Check the name.")
  assert.equal(error.position, 15)
  assert.equal(error.detail, null)
  assert.equal(error.constraint, null)
})

test("isCancelled accepts only the error of a cancelled statement", () => {
  assert.equal(isCancelled(cancelledError()), true)
  assert.equal(isCancelled(timedOutError(200)), true)
  assert.match(timedOutError(200).message, /time limit of 200 ms/)
  assert.equal(isCancelled(new PgError({ severity: "ERROR", code: "42601", message: "no" })), false)
  assert.equal(isCancelled(new ConnectionError("lost", "The server closed the connection.")), false)
  assert.equal(isCancelled(null), false)
})

test("the problem of a PgError comes from its SQLSTATE", () => {
  const cases = [
    ["25006", "read-only"],
    ["28P01", "wrong-password"],
    ["28000", "login"],
    ["57014", "cancelled"],
    ["42501", "permission"],
    ["23505", "constraint"],
    ["23502", "constraint"],
    ["22001", "value"],
    ["22P02", "value"],
    ["55P03", "locked"],
    // Neighbours of the codes above, which mean something else.
    ["25001", "other"],
    ["25P02", "other"],
    ["55006", "other"],
    ["57P01", "other"],
    ["42601", "other"],
    ["42P01", "other"],
    ["3D000", "other"],
    ["", "other"],
  ] as const
  for (const [code, problem] of cases) {
    const error = new PgError({ severity: "ERROR", code, message: "no" })
    assert.equal(error.problem, problem, code)
    assert.equal(error.code, code)
  }
})

test("an error of any engine is read by its problem, whatever its code", () => {
  class OtherError extends ServerError {
    override get problem(): ServerProblem {
      return this.code === "1317" ? "cancelled" : "other"
    }
  }
  const error = new OtherError({
    code: "1317",
    message: "Query execution was interrupted",
    detail: null,
    hint: null,
    position: null,
    where: null,
    schema: null,
    table: null,
    column: null,
    constraint: null,
  })
  assert.ok(new PgError({ severity: "ERROR", code: "42P01", message: "no" }) instanceof ServerError)
  assert.equal(error instanceof PgError, false)
  assert.equal(error.message, "Query execution was interrupted")
  assert.equal(isCancelled(error), true)
})
