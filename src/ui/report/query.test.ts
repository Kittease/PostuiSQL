import assert from "node:assert/strict"
import { test } from "node:test"
import { computedField, createFakeServices } from "../../core/fakes/index.ts"
import { readBlock, rowLimit } from "./query.ts"

test("a block reads one row more than it shows, and tells the engine to look for no more", async () => {
  const services = createFakeServices()
  const fields = [computedField("n")]
  const rows = Array.from({ length: rowLimit + 5 }, (_, index) => [String(index)])
  services.shop.respond("select n", { fields, rows })
  const [profile] = services.config.profiles.items
  assert.ok(profile !== undefined)
  const connection = await services.connections.connect(profile, null)
  const signal = new AbortController().signal
  const block = await readBlock(connection, "select n", new Map(), signal)
  assert.deepEqual([block.rows.length, block.cut], [rowLimit, true])
  assert.deepEqual(
    services.connections.opened.flatMap(({ portalLimits }) => portalLimits),
    [rowLimit + 1],
  )
})
