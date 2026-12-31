import assert from "node:assert/strict"
import { test } from "node:test"
import type { ConnectionTarget } from "../core/index.ts"
import { engineOf, engines } from "./index.ts"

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
