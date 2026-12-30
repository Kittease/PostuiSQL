import assert from "node:assert/strict"
import { test } from "node:test"
import { closest, editDistance } from "./suggest.ts"

test("counts edits, and a swap of two neighbours as one", () => {
  assert.equal(editDistance("query", "query"), 0)
  assert.equal(editDistance("", "abc"), 3)
  assert.equal(editDistance("kitten", "sitting"), 3)
  assert.equal(editDistance("qurey", "query"), 1)
})

test("suggests the closest word, whatever its case", () => {
  assert.equal(closest("PROFILS", ["reports", "profiles"]), "profiles")
  assert.equal(closest("formt", ["format", "no-color"]), "format")
})

test("suggests nothing when no word is close", () => {
  assert.equal(closest("shop", ["schema", "query"]), undefined)
  assert.equal(closest("a", ["b"]), undefined)
})
