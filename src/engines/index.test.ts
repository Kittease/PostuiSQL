import assert from "node:assert/strict"
import { test } from "node:test"
import { createFakeServices } from "../core/fakes/index.ts"
import { type ConnectionTarget, fileTarget } from "../core/index.ts"
import {
  engineOf,
  engineOfUrl,
  engines,
  engineWithId,
  hasPassword,
  isFile,
  otherEngines,
  typesOf,
  urlRule,
} from "./index.ts"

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
    enforcesSizes: true,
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

test("each URL scheme belongs to one engine, and a URL finds it whatever its case", () => {
  const schemes = engines.flatMap(({ profile }) => profile.urlSchemes)
  assert.equal(new Set(schemes).size, schemes.length)
  assert.ok(schemes.every((scheme) => scheme === scheme.toLowerCase()))
  for (const url of ["postgres://db/shop", "PostgreSQL://ada@db"]) {
    assert.equal(engineOfUrl(url)?.id, "postgresql", url)
  }
  assert.equal(engineOfUrl("MySQL://db/shop")?.id, "mysql")
  assert.equal(engineOfUrl("mariadb://db/shop")?.id, "mariadb")
  for (const text of ["", "shop", "postgres:db", "postgresql+asyncpg://db", " postgres://db"]) {
    assert.equal(engineOfUrl(text), null, text)
  }
  assert.equal(
    urlRule(),
    "A connection URL must start with postgres://, postgresql://, mariadb:// or mysql://.",
  )
})

test("the URL of a file can do without slashes, and no other can", () => {
  for (const url of ["sqlite:notes.db", "sqlite://notes.db", "SQLite:///data/a b#é.db"]) {
    assert.equal(engineOfUrl(url)?.id, "sqlite", url)
  }
  for (const text of ["sqlite", "sqlite.db", "sqlite3:notes.db", "file:notes.db", "C:\\notes.db"]) {
    assert.equal(engineOfUrl(text), null, text)
  }
})

test("only a file is one, and has no password to look for", () => {
  const file = fileTarget("sqlite", "/data/notes.db", false)
  assert.deepEqual([isFile(target), hasPassword(target)], [false, true])
  assert.deepEqual([isFile(file), hasPassword(file)], [true, false])
  assert.deepEqual(
    otherEngines().map(({ name }) => name),
    ["MariaDB", "MySQL", "SQLite"],
  )
})

test("an id that is absent is the one of PostgreSQL, and an unknown one is refused", () => {
  assert.equal(engineWithId(undefined).id, "postgresql")
  assert.throws(() => engineWithId("oracle"), /does not know the engine "oracle"/)
})
