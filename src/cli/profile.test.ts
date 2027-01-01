// What a command says when it has no password: the engine of the profile knows where one can be.
import assert from "node:assert/strict"
import { test } from "node:test"
import { createFakeServices, inventedProfile } from "../core/fakes/index.ts"
import { ConnectionError, type Engine, type Profile, RefusedError } from "../core/index.ts"
import { engines } from "../engines/index.ts"
import { postgresqlEngine } from "../engines/postgresql/postgresql.engine.ts"
import { commands } from "./commands/index.ts"
import { runInMemory } from "./testing.ts"

// A command finds an engine in the registry: this file adds one, in its own process.
const registry = engines as Engine[]
registry.unshift({ ...postgresqlEngine, id: "invented", profile: inventedProfile })

const shop: Profile = {
  scope: "repo",
  name: "shop",
  host: "localhost",
  port: 5432,
  database: "shop",
  user: "ada",
  sslMode: "prefer",
  sslRootCert: null,
  readOnly: false,
}

for (const [profile, help] of [
  [
    shop,
    "PostuiSQL looks in the system keychain, in PGPASSWORD, then in the pgpass file. Set PGPASSWORD, or add a line host:port:database:user:password to the pgpass file.",
  ],
  [{ ...shop, engine: "invented" }, "Write it on a stone."],
] as const) {
  test(`a missing password is explained by the engine: ${profile.engine}`, async () => {
    const services = createFakeServices()
    services.config.profiles.items = [profile]
    services.connections.failNext(new ConnectionError("password-missing", "Needs a password."))
    const { status, stderr } = await runInMemory(["schema", "list", "shop"], {
      commands,
      services,
    })
    assert.equal(status, 3)
    assert.equal(
      stderr,
      `error: The server asks for a password, and none was found for the profile "shop". ${help}\n`,
    )
  })
}

test("a profile that its engine refuses to open is a refusal, not a failed connection", async () => {
  const services = createFakeServices()
  services.config.profiles.items = [{ ...shop, readOnly: true }]
  services.connections.failNext(new RefusedError("It could not be kept read-only."))
  const { status, stderr } = await runInMemory(["query", "shop", "SELECT 1"], {
    commands,
    services,
  })
  assert.deepEqual([status, stderr], [4, "error: It could not be kept read-only.\n"])
})

test("a refused password comes from a place that the engine names", async () => {
  const services = createFakeServices()
  services.config.profiles.items = [{ ...shop, engine: "invented" }]
  services.connections.password = "right"
  const fails = async () => {
    const { status, stderr } = await runInMemory(["schema", "list", "shop"], { commands, services })
    assert.equal(status, 3)
    return stderr
  }
  services.secrets.fallback = { password: "wrong", source: "environment" }
  assert.match(await fails(), /The password came from the invented environment\.\n$/)
  await services.secrets.set({ scope: "repo", name: "shop" }, "wrong")
  assert.match(await fails(), /The password came from the system keychain\.\n$/)
})
