import assert from "node:assert/strict"
import { test } from "node:test"
import { findByName, type ScopedRef } from "./index.ts"

const items: ScopedRef[] = [
  { scope: "user", name: "shop" },
  { scope: "repo", name: "shop" },
  { scope: "user", name: "scratch" },
]

test("findByName prefers the copy of the repository", () => {
  assert.deepEqual(findByName(items, "shop"), { scope: "repo", name: "shop" })
})

test("findByName falls back to the copy of the user", () => {
  assert.deepEqual(findByName(items, "scratch"), { scope: "user", name: "scratch" })
})

test("findByName returns null for an unknown name", () => {
  assert.equal(findByName(items, "nope"), null)
})
