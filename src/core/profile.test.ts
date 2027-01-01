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

test("every copy of a profile or of a target keeps its SSH server, whatever else it has", () => {
  for (const choices of [
    { ssh: "bastion" },
    { channelBinding: "require", ssh: "bastion" },
    { engine: "other", ssh: "bastion" },
    { engine: "other", allowCleartextPassword: true, ssh: "ada@bastion:2222" },
  ] as const) {
    const { scope, name, ...place } = own
    const target = { ...place, ...choices }
    const tunnelled: Profile = { scope, name, ...target }
    // As text: what is undefined counts as absent, and the order of the keys has to be the same.
    const text = JSON.stringify
    assert.equal(text(activeProfile(tunnelled)), text(tunnelled))
    assert.equal(text(profileWithName(tunnelled, "new")), text({ scope, name: "new", ...target }))
    assert.equal(text(targetOf(tunnelled)), text(target))
    const other = { ...target, database: "crm" }
    assert.equal(text(targetOnDatabase(targetOf(tunnelled), "crm")), text(other))
  }
})

test("a copy of a profile without an engine has no such key", () => {
  const { scope, name, ...target } = own
  assert.deepEqual(activeProfile(own), { scope, name, ...target })
  assert.deepEqual(profileWithName(own, "new"), { ...own, name: "new" })
  assert.deepEqual(targetOf(own), target)
  assert.deepEqual(targetOnDatabase(targetOf(own), "crm"), { ...target, database: "crm" })
})
