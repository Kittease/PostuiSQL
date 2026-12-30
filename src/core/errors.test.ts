import assert from "node:assert/strict"
import { test } from "node:test"
import { ConnectionError, cancelledError, isCancelled, PgError, timedOutError } from "./index.ts"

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
