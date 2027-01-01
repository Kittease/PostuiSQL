import assert from "node:assert/strict"
import { test } from "node:test"
import { sampleProfiles } from "./fakes/index.ts"
import type { Profile } from "./profile.ts"
import { activeProfile, profileWithName, targetOf, targetOnDatabase } from "./profile.ts"

const [shop] = sampleProfiles
assert.ok(shop !== undefined)
const own: Profile = shop
const other: Profile = { ...shop, engine: "other" }

test("every copy of a profile or of a target keeps its engine", () => {
  assert.equal(activeProfile(other).engine, "other")
  assert.equal(profileWithName(other, "new").engine, "other")
  assert.equal(targetOf(other).engine, "other")
  assert.equal(targetOnDatabase(targetOf(other), "crm").engine, "other")
})

test("every copy of a profile or of a target keeps its channel binding", () => {
  const bound: Profile = { ...own, channelBinding: "require" }
  const { scope, name, ...target } = bound
  assert.deepEqual(activeProfile(bound), { scope, name, ...target })
  assert.deepEqual(profileWithName(bound, "new"), { ...bound, name: "new" })
  assert.deepEqual(targetOf(bound), target)
  assert.deepEqual(targetOnDatabase(targetOf(bound), "crm"), { ...target, database: "crm" })
})

test("a copy of a profile without an engine has no such key", () => {
  const { scope, name, ...target } = own
  assert.deepEqual(activeProfile(own), { scope, name, ...target })
  assert.deepEqual(profileWithName(own, "new"), { ...own, name: "new" })
  assert.deepEqual(targetOf(own), target)
  assert.deepEqual(targetOnDatabase(targetOf(own), "crm"), { ...target, database: "crm" })
})
