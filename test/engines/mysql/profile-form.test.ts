// The profiles of MySQL and MariaDB in the interface: how one is created, what its form asks, and the
// consent to send a password as it is, which every copy of the profile keeps.
import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { createFakeServices } from "../../../src/core/fakes/index.ts"
import type { Profile } from "../../../src/core/index.ts"
import { serverOf } from "../../../src/launch.ts"
import { openedDialog } from "../../../src/ui/components/dialog.ts"
import { connectToServer } from "../../../src/ui/session.ts"
import { openUiTest, type UiTest } from "../../helpers/ui.ts"

const shop: Profile = {
  scope: "repo",
  name: "shop-my",
  host: "db.internal",
  port: 3306,
  database: "shop",
  user: "ada",
  sslMode: "prefer",
  sslRootCert: null,
  readOnly: false,
  engine: "mysql",
  allowCleartextPassword: true,
}

async function open(columns: number, rows: number, ...profiles: Profile[]): Promise<UiTest> {
  const services = createFakeServices()
  if (profiles.length > 0) {
    services.config.profiles.items = profiles
  }
  const ui = openUiTest({ services, columns, rows })
  await ui.settle()
  return ui
}

async function press(ui: UiTest, ...keys: string[]): Promise<void> {
  ui.press(...keys)
  await ui.settle()
}

const paste = async (ui: UiTest, text: string) => {
  ui.terminal.input(`\x1b[200~${text}\x1b[201~`)
  await ui.settle()
}

function fieldsOf(ui: UiTest): string[] {
  const dialog = openedDialog(ui.app.state)
  assert.ok(dialog?.kind === "form", "no form is open")
  return dialog.fields.map(({ name }) => name)
}

const lastSaved = (ui: UiTest) => ui.services.config.profiles.items.at(-1)

const fields = [
  ...["name", "host", "port", "database", "user", "password", "sslMode"],
  ...["allowCleartextPassword", "readOnly", "scope"],
]

for (const [columns, rows] of [
  [80, 24],
  [160, 50],
] as const) {
  describe(`at ${columns}x${rows}`, () => {
    for (const [id, name, moves] of [
      ["mariadb", "MariaDB", []],
      ["mysql", "MySQL", ["j"]],
    ] as const) {
      test(`N lists the engines, then asks for a server of ${name}`, async () => {
        const ui = await open(columns, rows)
        await press(ui, "N")
        assert.match(ui.screen(), /MariaDB[\s\S]*MySQL[\s\S]*SQLite/)
        await press(ui, ...moves, "enter")
        assert.deepEqual(fieldsOf(ui), fields)
        assert.match(ui.screen(), new RegExp(`New ${name} profile`))
        assert.match(ui.screen(), new RegExp(`Paste a ${id}:// URL`))
        assert.match(ui.screen(), /3306/)
        assert.match(ui.screen(), /Cleartext password/)
        // The last field and the buttons are in view too.
        assert.match(ui.screen(), /Save in/)
        ui.terminal.type("crm")
        ui.press("tab", "tab", "tab")
        ui.terminal.type("crm")
        ui.press("tab")
        ui.terminal.type("ada")
        await press(ui, "enter")
        assert.deepEqual(lastSaved(ui), {
          scope: "repo",
          name: "crm",
          host: "localhost",
          port: 3306,
          database: "crm",
          user: "ada",
          sslMode: "prefer",
          sslRootCert: null,
          readOnly: false,
          engine: id,
        })
      })
    }

    test("a pasted URL gives the engine, the port and the consent", async () => {
      const ui = await open(columns, rows)
      await press(ui, "n")
      assert.equal(fieldsOf(ui).includes("allowCleartextPassword"), false)
      await paste(ui, "mysql://eve:pw@db.internal/crm?allow_cleartext_password=true")
      assert.deepEqual(fieldsOf(ui), fields)
      assert.match(ui.screen(), /Filled from the URL\./)
      // Back to PostgreSQL, whose form has no such field.
      await paste(ui, "postgres://eve@db.internal/crm")
      assert.equal(fieldsOf(ui).includes("allowCleartextPassword"), false)
      await paste(ui, "mysql://eve@db.internal/crm?allow_cleartext_password=true")
      await press(ui, "enter")
      const saved = lastSaved(ui)
      assert.deepEqual(
        [saved?.engine, saved?.port, saved?.allowCleartextPassword],
        ["mysql", 3306, true],
      )
    })

    test("an edit and a copy keep the consent, and so does the connection", async () => {
      const ui = await open(columns, rows, shop)
      await press(ui, "e", "end", "2", "enter")
      assert.deepEqual(lastSaved(ui), { ...shop, name: "shop-my2" })
      await press(ui, "y", "enter")
      assert.deepEqual(lastSaved(ui), { ...shop, name: "shop-my2-copy" })
      await press(ui, "enter")
      const { connection } = ui.app.state.session
      assert.equal(connection?.target.engine, "mysql")
      assert.equal(connection?.target.allowCleartextPassword, true)
    })

    test(":db says that the Schema panel has every database", async () => {
      const ui = await open(columns, rows, shop)
      await press(ui, "enter", ":")
      ui.terminal.type("db other")
      await press(ui, "enter")
      assert.match(
        ui.screen(),
        /One connection shows every database of MySQL: see the Schema panel\./,
      )
      assert.equal(ui.app.state.session.connection?.target.database, "shop")
    })

    test("a URL that is saved keeps the consent", async () => {
      const ui = await open(columns, rows)
      const server = serverOf("mysql://ada@db.internal/shop?allow_cleartext_password=true")
      ui.app.run(() => connectToServer(ui.app, server))
      await ui.settle()
      assert.equal(ui.app.state.profile?.allowCleartextPassword, true)
      assert.equal(ui.app.state.session.connection?.target.allowCleartextPassword, true)
    })
  })
}
