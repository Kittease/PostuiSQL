// What does not need a server. The rest is in `apply.int.test.ts`.
import assert from "node:assert/strict"
import { test } from "node:test"
import { createFakeServices, sampleProfiles } from "../core/fakes/index.ts"
import { type Change, findByName, type Profile, RefusedError } from "../core/index.ts"
import { applyChanges } from "../engines/postgresql/data.ts"

test("a read-only session refuses without sending SQL", async () => {
  const services = createFakeServices()
  const profile = findByName(sampleProfiles, "shop-prod") as Profile
  const connection = await services.connections.connect(profile, null)
  const change: Change = {
    kind: "delete",
    id: "d",
    relation: { schema: "public", name: "orders" },
    key: [{ column: "id", value: "1042" }],
    original: [],
  }
  await assert.rejects(
    applyChanges(connection, [change], services.shop.snapshot()),
    new RefusedError("This profile is read-only. Nothing was written."),
  )
  assert.deepEqual(services.connections.current?.statements, [])
})
