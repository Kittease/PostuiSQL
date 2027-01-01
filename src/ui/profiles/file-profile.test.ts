// The profiles whose database is a file, in the interface: their form, a URL that changes the form,
// and the connection, which asks for no password.
import assert from "node:assert/strict"
import { join, resolve } from "node:path"
import { describe, test } from "node:test"
import { openUiTest, type UiTest } from "../../../test/helpers/ui.ts"
import { createFakeServices, type FakeServices } from "../../core/fakes/index.ts"
import { fileProfile, fileTarget, type Profile } from "../../core/index.ts"
import { otherEngines } from "../../engines/index.ts"
import { openedDialog } from "../components/dialog.ts"
import { takeOffer } from "./temporary.ts"

const sizes = [
  [80, 24],
  [160, 50],
] as const

const engine = otherEngines().find(({ profile }) => profile.files !== null)
assert.ok(engine)
const { id, name: engineName } = engine
const scheme = engine.profile.urlSchemes[0] ?? ""
const path = resolve("/data/my notes é #1 50%.db")
const fields = ["name", "path", "readOnly", "scope"]
const serverFields = ["name", "host", "port", "database", "user", "password", "sslMode"]

const notes: Profile = fileProfile({ scope: "repo", name: "notes" }, id, path, false)

/** Services where the file is there, and where looking for a password is a mistake. */
function services(...profiles: Profile[]): FakeServices {
  const fakes = createFakeServices()
  const [server] = fakes.config.profiles.items
  assert.ok(server)
  fakes.config.profiles.items = [...profiles, server]
  for (const file of [path, resolve("/data/other.db")]) {
    const [, shop] = fakes.connections.databases
    assert.ok(shop)
    fakes.connections.databases.push(
      Object.assign(Object.create(Object.getPrototypeOf(shop)), shop, { name: file }),
    )
  }
  const refuse = async () => assert.fail("A password was looked for.")
  fakes.secrets.find = refuse
  fakes.secrets.get = refuse
  fakes.secrets.set = refuse
  return fakes
}

async function open(size: readonly [number, number], ...profiles: Profile[]): Promise<UiTest> {
  const ui = openUiTest({ services: services(...profiles), columns: size[0], rows: size[1] })
  await ui.settle()
  return ui
}

async function press(ui: UiTest, ...keys: string[]): Promise<void> {
  ui.press(...keys)
  await ui.settle()
}

const paste = (ui: UiTest, text: string) => ui.terminal.input(`\x1b[200~${text}\x1b[201~`)
const saved = (ui: UiTest) => ui.services.config.profiles.items
const messages = (ui: UiTest) =>
  ui.app.state.messages.log.messages.map(({ message }) => message).join("\n")

function formOf(ui: UiTest) {
  const dialog = openedDialog(ui.app.state)
  assert.ok(dialog?.kind === "form", "no form is open")
  return dialog
}
const fieldsOf = (ui: UiTest) => formOf(ui).fields.map(({ name }) => name)

for (const size of sizes) {
  describe(`at ${size[0]}x${size[1]}`, () => {
    test("N asks for a name and a file, and saves them without asking for a password", async () => {
      const ui = await open(size)
      await press(ui, "N")
      // The engines are in a list first, when there are several.
      const others = otherEngines()
      assert.equal(openedDialog(ui.app.state)?.kind, others.length > 1 ? "select" : "form")
      const moves = others.length > 1 ? [...others.slice(0, others.indexOf(engine)), engine] : []
      await press(ui, ...moves.map((one) => (one === engine ? "enter" : "j")))
      assert.deepEqual(fieldsOf(ui), fields)
      assert.match(ui.screen(), new RegExp(`New ${engineName} profile`))
      assert.doesNotMatch(ui.screen(), /Password|SSL|Host|postgres:/)
      ui.terminal.type("notes")
      ui.press("tab")
      ui.terminal.type(` ${path} `)
      await press(ui, "enter")
      assert.equal(openedDialog(ui.app.state), null)
      assert.deepEqual(saved(ui).at(-1), notes)
    })

    test("a pasted URL changes the form to the fields of its engine, both ways", async () => {
      const ui = await open(size)
      await press(ui, "n")
      assert.deepEqual(fieldsOf(ui).slice(0, 7), serverFields)
      paste(ui, `${scheme}:${path}`)
      await ui.settle()
      assert.deepEqual(fieldsOf(ui), fields)
      assert.match(ui.screen(), /Filled from the URL\./)
      assert.doesNotMatch(ui.screen(), /SSL mode|Host/)
      paste(ui, "postgres://eve@db.internal/crm")
      await ui.settle()
      assert.deepEqual(fieldsOf(ui).slice(0, 7), serverFields)
      assert.match(ui.screen(), /db\.internal/)
      assert.match(ui.screen(), /Paste a postgres:\/\/ URL/)
      paste(ui, `${scheme}:${path}`)
      await press(ui, "enter")
      const last = saved(ui).at(-1)
      assert.deepEqual([last?.engine, last?.database, last?.host], [id, path, ""])
    })

    test("the connection opens, is tested and is described without a password", async () => {
      const ui = await open(size, notes)
      await press(ui, "e")
      assert.deepEqual(fieldsOf(ui), fields)
      await press(ui, "ctrl+t")
      // The test of a connection is no effect of the app: `settle` does not wait for it.
      await new Promise<void>((done) => setImmediate(done))
      ui.terminal.settle()
      assert.match(ui.screen(), new RegExp(`The connection works: ${engineName}`))
      assert.doesNotMatch(ui.screen(), /encrypted/)
      await press(ui, "escape")
      await press(ui, "enter")
      assert.equal(ui.app.state.session.connection?.target.database, path)
      assert.equal(ui.services.connections.current?.target.engine, id)
      assert.match(ui.terminal.screen().at(-2) ?? "", /notes/)
    })
  })
}

test("a typed URL is read as a pasted one", async () => {
  const ui = await open(sizes[0])
  await press(ui, "n")
  ui.terminal.type(`${scheme}:${path}`)
  await press(ui, "enter")
  assert.deepEqual(fieldsOf(ui), fields)
  await press(ui, "enter")
  const last = saved(ui).at(-1)
  assert.deepEqual([last?.engine, last?.database], [id, path])
})

test("a URL without a file changes nothing, and says why", async () => {
  const ui = await open(sizes[0])
  await press(ui, "n")
  paste(ui, `${scheme}:`)
  await ui.settle()
  assert.deepEqual(fieldsOf(ui).slice(0, 7), serverFields)
  assert.match(ui.screen(), /names no file/)
})

test("an edit and a copy keep the file, and a relative path becomes whole", async () => {
  const ui = await open(sizes[0], notes)
  await press(ui, "y", "enter")
  assert.deepEqual(
    saved(ui).find(({ name }) => name === "notes-copy"),
    { ...notes, name: "notes-copy" },
  )
  await press(ui, "g", "g", "e", "tab", "ctrl+u")
  ui.terminal.type("here.db")
  await press(ui, "enter")
  assert.equal(saved(ui).find(({ name }) => name === "notes")?.database, resolve("here.db"))
})

test("a file that is not saved is named with its folder, once, and y saves it", async () => {
  const ui = openUiTest({ services: services(), columns: 160, rows: 50 })
  const server = {
    target: fileTarget(id, path, false),
    password: null,
    options: {},
    warnings: [],
  }
  ui.app.run(async () => takeOffer(ui.app, { temporary: { name: ".env", server }, problem: null }))
  await ui.settle()
  assert.ok(messages(ui).includes(`.env leads to ${path}. Open it to connect.`), messages(ui))
  await press(ui, "G", "enter")
  const short = join("data", "my notes é #1 50%.db")
  assert.equal(ui.app.state.profile?.name, short)
  const status = ui.terminal.screen().at(-2) ?? ""
  assert.equal(status.split(short).length, 2, status)
  await press(ui, "g", "1", "G", "y")
  assert.deepEqual(fieldsOf(ui), fields)
  await press(ui, "enter")
  const last = saved(ui).at(-1)
  assert.deepEqual([last?.engine, last?.database], [id, path])
})

test(":db says that a file has one database, and is not in the list of commands", async () => {
  const ui = await open(sizes[0], notes)
  await press(ui, "enter")
  ui.press(":")
  ui.terminal.type("db other")
  await press(ui, "enter")
  const expected = `${engineName} has one database per connection. Open another profile.`
  assert.ok(messages(ui).includes(expected), messages(ui))
  assert.equal(ui.app.state.session.connection?.target.database, path)
})
