import assert from "node:assert/strict"
import { test } from "node:test"
import { applyProblemOf } from "./change.ts"
import { PgError } from "./errors.ts"

test("an error of the server is sorted by its code", () => {
  const cases = [
    ["23505", "constraint"],
    ["23502", "constraint"],
    ["22001", "constraint"],
    ["42501", "permission"],
    ["42P01", "error"],
    ["40P01", "error"],
  ] as const
  for (const [code, problem] of cases) {
    assert.equal(applyProblemOf(new PgError({ severity: "ERROR", code, message: "no" })), problem)
  }
})
