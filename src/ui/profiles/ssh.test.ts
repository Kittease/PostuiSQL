// A profile behind an SSH server keeps it through the form, the list and the connection. Without it,
// the password would go to what this machine calls by the name of the host.
import assert from "node:assert/strict"
import { test } from "node:test"
import { openUiTest, type UiTest } from "../../../test/helpers/ui.ts"
import { createFakeServices } from "../../core/fakes/index.ts"
import type { Profile } from "../../core/index.ts"
import { switchDatabase } from "../session.ts"

const behind: Profile = {
  scope: "repo",
  name: "shop",
  host: "db.internal",
  port: 5432,
  database: "shop",
  user: "ada",
  sslMode: "prefer",
  sslRootCert: null,
  readOnly: false,
  ssh: "ada@bastion",
}

/** Opens the interface with the cursor on the only profile. */
async function open(): Promise<UiTest> {
  const services = createFakeServices()
  services.config.profiles.items = [behind]
  const ui = openUiTest({ services })
  await ui.settle()
  return ui
}

async function press(ui: UiTest, ...keys: string[]): Promise<void> {
  ui.press(...keys)
  await ui.settle()
}

const saved = (ui: UiTest) =>
  ui.services.config.profiles.items.map(({ name, host, ssh }) => [name, host, ssh])

test("an edit, a new name and a copy keep the SSH server", async () => {
  const ui = await open()
  await press(ui, "e", "end", "2", "enter")
  assert.deepEqual(saved(ui), [["shop2", "db.internal", "ada@bastion"]])
  await press(ui, "y", "enter")
  assert.deepEqual(saved(ui), [
    ["shop2", "db.internal", "ada@bastion"],
    ["shop2-copy", "db.internal", "ada@bastion"],
  ])
})

test("a pasted URL of a server leaves the SSH server, and that of a file has none", async () => {
  const ui = await open()
  await press(ui, "e")
  ui.terminal.input("\x1b[200~mysql://eve@other.internal/crm\x1b[201~")
  await press(ui, "enter")
  assert.deepEqual(saved(ui), [["shop", "other.internal", "ada@bastion"]])
  await press(ui, "e")
  ui.terminal.input("\x1b[200~sqlite:///data/notes.db\x1b[201~")
  await press(ui, "enter")
  assert.deepEqual(saved(ui), [["shop", "", undefined]])
  assert.equal("ssh" in (ui.services.config.profiles.items[0] ?? {}), false)
})

test("the connection, its other databases and a new name of its profile keep it", async () => {
  const ui = await open()
  const { state } = ui.app
  await press(ui, "enter")
  assert.equal(state.session.connection?.target.ssh, "ada@bastion")
  assert.equal(state.profile?.ssh, "ada@bastion")
  ui.app.run(() => switchDatabase(ui.app, "postgres"))
  await ui.settle()
  assert.equal(state.session.connection?.target.database, "postgres")
  assert.equal(state.session.connection?.target.ssh, "ada@bastion")
  await press(ui, "1", "e", "end", "2", "enter")
  assert.equal(state.profile?.name, "shop2")
  assert.equal(state.profile?.ssh, "ada@bastion")
})

test("the test of a connection in the form goes through the SSH server", async () => {
  const ui = await open()
  await press(ui, "e", "ctrl+t")
  // It runs behind the form, which `settle` does not wait for.
  for (let turn = 0; turn < 3; turn++) {
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
  assert.equal(ui.services.connections.opened.at(-1)?.target.ssh, "ada@bastion")
})
