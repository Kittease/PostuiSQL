// Each call of the services goes to the driver of the engine of its connection, and to no other.
import assert from "node:assert/strict"
import { test } from "node:test"
import { createFakeServices, type FakeServices } from "../core/fakes/index.ts"
import type { ConnectionTarget, EngineDriver } from "../core/index.ts"
import { driverFactories } from "../generated/drivers.ts"
import { createServerServices } from "./drivers.ts"
import { engines } from "./index.ts"

const target: ConnectionTarget = {
  host: "localhost",
  port: 5432,
  database: "shop",
  user: "ada",
  sslMode: "prefer",
  sslRootCert: null,
  readOnly: false,
}

function driver(id: string, { connections, catalog, data }: FakeServices): EngineDriver {
  return { id, connections, catalog, data }
}

const sql = "SELECT id FROM public.customers"

for (const engine of [undefined, "postgresql", "other"]) {
  test(`a target with the engine ${engine} reaches its driver only`, async () => {
    const postgresql = createFakeServices()
    const other = createFakeServices()
    // The order of the drivers means nothing.
    const { connections, catalog, data } = createServerServices([
      driver("other", other),
      driver("postgresql", postgresql),
    ])
    const [used, unused] = engine === "other" ? [other, postgresql] : [postgresql, other]
    const connection = await connections.connect(
      engine === undefined ? target : { ...target, engine },
      null,
    )
    assert.ok(used.connections.current !== null)
    assert.equal(unused.connections.current, null)

    assert.ok((await catalog.databases(connection)).includes("shop"))
    const { relations } = await catalog.snapshot(connection)
    const customers = relations.find(({ name }) => name === "customers")
    assert.ok(customers !== undefined)
    assert.equal((await catalog.refresh(connection)).relations.length, relations.length)
    assert.ok((await catalog.detail(connection, customers)).indexes.length > 0)
    assert.match(await catalog.ddl(connection, customers), /^CREATE TABLE/)

    const source = await data.open(connection, sql, [], { windowSize: 2 })
    assert.equal((await source.fetch(0, 2)).rows.length, 2)
    assert.deepEqual(await data.apply(connection, []), { ok: true, applied: [] })
    const rows = { relation: customers, columns: customers.columns.slice(0, 1), rows: [] }
    assert.deepEqual(await data.importRows(connection, rows), { ok: true, count: 0 })
    assert.equal(used.data.applied.length, 1)
    assert.equal(unused.data.applied.length, 0)
  })
}

test("a target of an engine without a driver is refused by its name, and reaches no server", async () => {
  const fakes = createFakeServices()
  const { connections, catalog } = createServerServices([driver("postgresql", fakes)])
  const refused = {
    name: "RefusedError",
    message: 'PostuiSQL does not know the engine "oracle". Use one of these: postgresql.',
  }
  await assert.rejects(connections.connect({ ...target, engine: "oracle" }, null), refused)
  assert.equal(fakes.connections.current, null)
  const connection = await fakes.connections.connect({ ...target, engine: "oracle" }, null)
  await assert.rejects(catalog.snapshot(connection), refused)
})

test("every engine has a driver with its id, and no other driver is there", () => {
  const drivers = driverFactories.map((create) => create().id)
  assert.deepEqual(drivers.toSorted(), engines.map(({ id }) => id).toSorted())
})
