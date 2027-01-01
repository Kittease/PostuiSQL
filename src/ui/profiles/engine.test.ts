// A profile of another engine keeps it through the form, the list and the connection. Without its
// engine, a target would be taken for one of PostgreSQL and be offered `PGPASSWORD`.
import assert from "node:assert/strict"
import { test } from "node:test"
import { openUiTest, type UiTest } from "../../../test/helpers/ui.ts"
import { createFakeServices, inventedProfile } from "../../core/fakes/index.ts"
import type { Engine, Profile } from "../../core/index.ts"
import { engines } from "../../engines/index.ts"
import { postgresqlEngine } from "../../engines/postgresql/postgresql.engine.ts"
import { offerOf, serverOf } from "../../launch.ts"
import { openedDialog } from "../components/dialog.ts"
import { connectToServer, switchDatabase } from "../session.ts"
import { readPastedUrl } from "./pasted-url.ts"
import { takeOffer } from "./temporary.ts"

// The interface finds an engine in the registry: this file adds one, in its own process.
const invented: Engine = {
  ...postgresqlEngine,
  id: "invented",
  name: "InventedDB",
  profile: inventedProfile,
}
const registry = engines as Engine[]
registry.unshift(invented)

const legacy: Profile = {
  scope: "repo",
  name: "legacy",
  host: "old.internal",
  port: 1234,
  database: "shop",
  user: "ada",
  sslMode: "prefer",
  sslRootCert: null,
  readOnly: false,
  engine: "invented",
}

/** Opens the interface with the cursor on the only profile, which is of the invented engine. */
async function open(): Promise<UiTest> {
  const services = createFakeServices()
  services.config.profiles.items = [legacy]
  const ui = openUiTest({ services })
  await ui.settle()
  return ui
}

async function press(ui: UiTest, ...keys: string[]): Promise<void> {
  ui.press(...keys)
  await ui.settle()
}

function fieldsOf(ui: UiTest): string[] {
  const dialog = openedDialog(ui.app.state)
  assert.ok(dialog?.kind === "form", "no form is open")
  return dialog.fields.map(({ name }) => name)
}

const saved = (ui: UiTest) =>
  ui.services.config.profiles.items.map(({ name, port, engine }) => [name, port, engine])

test("the form has the fields of the engine of the profile", async () => {
  const ui = await open()
  await press(ui, "e")
  const own = ["name", "host", "port", "database", "user", "password", "readOnly", "scope"]
  assert.deepEqual(fieldsOf(ui), own)
  assert.match(ui.screen(), /Paste a invented:\/\/ URL/)
  await press(ui, "escape")
  // A new profile is one of PostgreSQL, wherever its engine is in the list.
  await press(ui, "n")
  const added = ["sslMode", "channelBinding"]
  assert.deepEqual(fieldsOf(ui), [...own.slice(0, 6), ...added, "readOnly", "scope"])
  assert.match(ui.screen(), /Paste a postgres:\/\/ URL/)
})

test("an edit, a new name and a copy keep the engine", async () => {
  const ui = await open()
  await press(ui, "e", "end", "2", "enter")
  assert.deepEqual(saved(ui), [["legacy2", 1234, "invented"]])
  await press(ui, "y", "enter")
  assert.deepEqual(saved(ui), [
    ["legacy2", 1234, "invented"],
    ["legacy2-copy", 1234, "invented"],
  ])
})

test("a pasted URL gives its engine to the profile, and one of PostgreSQL gives none", async () => {
  const ui = await open()
  await press(ui, "n")
  ui.terminal.input("\x1b[200~invented://eve@db.internal/sales\x1b[201~")
  await press(ui, "enter")
  await press(ui, "n")
  ui.terminal.input("\x1b[200~postgres://eve@db.internal/crm\x1b[201~")
  await press(ui, "enter")
  assert.deepEqual(saved(ui).slice(1), [
    ["sales", 1234, "invented"],
    ["crm", 5432, undefined],
  ])
  assert.equal("engine" in (ui.services.config.profiles.items.at(-1) ?? {}), false)
  assert.equal(readPastedUrl("oracle://eve@db/shop", {}), null)
})

test("the connection, its other databases and a new name of its profile keep the engine", async () => {
  const ui = await open()
  await press(ui, "enter")
  const { state } = ui.app
  assert.equal(state.session.connection?.target.engine, "invented")
  assert.equal(state.profile?.engine, "invented")
  ui.app.run(() => switchDatabase(ui.app, "postgres"))
  await ui.settle()
  assert.equal(state.session.connection?.target.database, "postgres")
  assert.equal(state.session.connection?.target.engine, "invented")
  await press(ui, "1", "e", "end", "2", "enter")
  assert.equal(state.profile?.name, "legacy2")
  assert.equal(state.profile?.engine, "invented")
})

test("a URL of the engine is opened, offered and saved with it", async () => {
  const server = serverOf("invented://ada@db.internal/shop")
  const ui = await open()
  ui.app.run(() => connectToServer(ui.app, server))
  await ui.settle()
  assert.equal(ui.app.state.profile?.engine, "invented")
  assert.equal(ui.app.state.session.connection?.target.engine, "invented")

  const environment = {
    platform: "linux" as const,
    env: { DATABASE_URL: "invented://ada@db.internal/shop" },
    cwd: "/work",
    home: "/home/ada",
    isDirectory: () => false,
    realPath: (path: string) => path,
  }
  const files = { isFile: () => false, exists: () => false, readText: async () => null }
  const offer = await offerOf(environment, files)
  assert.equal(offer.problem, null)
  assert.equal(offer.temporary?.server.target.engine, "invented")
  // One of a system without an engine is still ignored without a message.
  environment.env.DATABASE_URL = "oracle://ada@db.internal/shop"
  assert.deepEqual(await offerOf(environment, files), { temporary: null, problem: null })

  const other = openUiTest({ services: createFakeServices() })
  other.app.run(async () => takeOffer(other.app, offer))
  await other.settle()
  await press(other, "G", "y", "enter")
  assert.equal(other.services.config.profiles.items.at(-1)?.engine, "invented")
})

test("a refused password comes from a place that the engine names", async () => {
  const ui = await open()
  ui.services.connections.password = "right"
  ui.services.secrets.fallback = { password: "wrong", source: "environment" }
  await press(ui, "enter")
  const logged = ui.app.state.messages.log.messages.map(({ message }) => message).join("\n")
  assert.match(logged, /The server refused the password of the invented environment: password auth/)
})
