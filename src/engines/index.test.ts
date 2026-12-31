import assert from "node:assert/strict"
import { test } from "node:test"
import { createFakeServices } from "../core/fakes/index.ts"
import type { ConnectionTarget } from "../core/index.ts"
import { engineOf, engines, typesOf } from "./index.ts"

const target: ConnectionTarget = {
  host: "localhost",
  port: 5432,
  database: "shop",
  user: "ada",
  sslMode: "prefer",
  sslRootCert: null,
  readOnly: false,
}

test("each engine has an id of its own", () => {
  assert.equal(new Set(engines.map(({ id }) => id)).size, engines.length)
})

test("a target that names no engine is one of PostgreSQL", () => {
  assert.equal(engineOf(target).id, "postgresql")
  assert.equal(engineOf({ ...target, engine: "postgresql" }).id, "postgresql")
})

test("a target of an engine that this version does not have is refused by its name", () => {
  assert.throws(() => engineOf({ ...target, engine: "oracle" }), {
    name: "RefusedError",
    message: /^PostuiSQL does not know the engine "oracle"\. Use one of these: .*\bpostgresql\b/,
  })
})

test("PostgreSQL has its name, and can do all that the interface asks about", () => {
  const { name, capabilities, describeServer } = engineOf(target)
  assert.equal(name, "PostgreSQL")
  assert.deepEqual(capabilities, {
    schemas: true,
    databases: true,
    readOnly: true,
    explain: "measure",
  })
  const server = { version: "18.1", versionNumber: 180_001, encrypted: true }
  assert.equal(describeServer(server), "PostgreSQL 18.1")
})

test("the types of a connection are those of its engine and those of its database", async () => {
  const connection = await createFakeServices().connections.connect(target, null)
  const types = typesOf(connection)
  const [status] = connection.types
  assert.ok(status?.kind === "enum")
  assert.deepEqual(types.labels(status.oid), status.labels)
  assert.equal(types.oid(status.name), status.oid)
  assert.equal(types.codec(23).typeName, "integer")
  assert.equal(engineOf(target).types([]).labels(status.oid), null)
  await connection.close()
})
