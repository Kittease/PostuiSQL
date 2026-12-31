import assert from "node:assert/strict"
import { test } from "node:test"
import type { ConnectionTarget } from "../core/connection.ts"
import { RefusedError } from "../core/errors.ts"
import { computedField, createFakeServices } from "../core/fakes/index.ts"
import { createDataService } from "../engines/postgresql/data.ts"

function targetWith(readOnly: boolean): ConnectionTarget {
  return {
    host: "localhost",
    port: 5432,
    database: "shop",
    user: "postgres",
    sslMode: "prefer",
    sslRootCert: null,
    readOnly,
  }
}

test("opens a statement", async () => {
  const { connections, catalog, shop } = createFakeServices()
  const connection = await connections.connect(targetWith(false), null)
  shop.respond("SHOW port", { fields: [computedField("port", 25)], rows: [["5432"]] })
  const source = await createDataService(catalog).open(connection, "SHOW port")
  assert.deepEqual((await source.fetch(0, 10)).rows, [["5432"]])
})

test("refuses to write on a read-only profile, without sending anything", async () => {
  const { connections, catalog } = createFakeServices()
  const connection = await connections.connect(targetWith(true), null)
  await assert.rejects(createDataService(catalog).apply(connection, []), RefusedError)
  assert.deepEqual(connections.current?.statements, [])
})
