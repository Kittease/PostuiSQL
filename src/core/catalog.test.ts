import assert from "node:assert/strict"
import { test } from "node:test"
import { relationRef } from "./catalog.ts"
import { createShopDatabase } from "./fakes/index.ts"

test("relationRef keeps only the schema and the name", () => {
  const refs = createShopDatabase().snapshot().relations.map(relationRef)
  assert.deepEqual(refs[0], { schema: "audit", name: "events" })
})
