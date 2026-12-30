// Opens the interface on the real services: profiles in files, the keychain of the system, and a
// copy of the seed.
import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, test } from "node:test"
import { createTestApp } from "tui"
import { createAgent } from "tui/agent"
import { createServices } from "../src/services.ts"
import { createApp } from "../src/ui/app.ts"
import { createTestDatabase } from "./helpers/db.ts"
import { closedPort } from "./helpers/servers.ts"

const db = createTestDatabase()
const directory = realpathSync(mkdtempSync(join(tmpdir(), "postuisql-")))
after(() => rmSync(directory, { recursive: true, force: true }))

// Nothing of whoever runs the tests: neither profiles nor passwords. The entries of a repository in
// the keychain have its path in their name, so none can exist for this one.
const pgpass = join(directory, "pgpass")
process.env.PGPASSFILE = pgpass
delete process.env.PGPASSWORD

const { hostname, port } = new URL(db.url())
const profile = (name: string, serverPort: number | string, user = "readonly") =>
  `[profiles.${name}]\nhost = "${hostname}"\nport = ${serverPort}\ndatabase = "${db.name}"\nuser = "${user}"\nread_only = true\n`
mkdirSync(join(directory, ".postuisql"))
writeFileSync(
  join(directory, ".postuisql", "profiles.toml"),
  // The role of the last one can write: only the profile prevents it.
  profile("seed", port) +
    profile("down", await closedPort()) +
    profile("guarded", port, "postuisql"),
)

/** The real services, with an empty home directory. Docker needs the real one, so it is put back. */
function servicesOfProject() {
  const { HOME, USERPROFILE } = process.env
  process.env.HOME = join(directory, "home")
  process.env.USERPROFILE = process.env.HOME
  try {
    return createServices({ projectDir: directory, warn: assert.fail })
  } finally {
    restore("HOME", HOME)
    restore("USERPROFILE", USERPROFILE)
  }
}

function restore(name: string, value: string | undefined): void {
  if (value === undefined) {
    delete process.env[name]
  } else {
    process.env[name] = value
  }
}

/** Opens the interface. `finish` closes it, and the connection with it. */
async function openInterface() {
  const services = servicesOfProject()
  const app = createApp(services, "dark", await services.config.settings())
  const terminal = createTestApp({ columns: 80, rows: 24, view: app.view, keys: app.keys })
  app.start({ redraw: () => terminal.frame.redraw(), stop: () => {}, lend: (work) => work() })
  const settle = async () => {
    await app.idle()
    terminal.settle()
  }
  await settle()
  return {
    app,
    terminal,
    press: async (...keys: string[]) => {
      for (const key of keys) {
        terminal.press(key)
      }
      await settle()
    },
    screen: () => terminal.screen().join("\n"),
    finish: async () => {
      app.detach()
      await app.idle()
    },
  }
}

/** Waits until the server has that many sessions of the interface: it ends them a moment later. */
async function expectSessions(count: number): Promise<void> {
  const sql = `SELECT count(*) FROM pg_stat_activity WHERE datname = '${db.name}' AND usename = 'readonly'`
  let found = db.psql(sql)
  for (let tries = 0; found !== String(count) && tries < 20; tries++) {
    await new Promise<void>((resolve) => setTimeout(resolve, 100))
    found = db.psql(sql)
  }
  assert.equal(found, String(count))
}

test("connects to the seed with a typed password and shows it, then disconnects", async (t) => {
  const ui = await openInterface()
  t.after(ui.finish)
  assert.match(ui.screen(), /○ seed +RO repo/)

  await ui.press("enter")
  assert.match(ui.screen(), /Password for seed/)
  ui.terminal.type("wr0ng")
  await ui.press("enter")
  assert.match(ui.screen(), /password authentication/)
  assert.match(ui.screen(), /for user "readonly"\./)

  ui.terminal.type("readonly")
  const typed = JSON.stringify(createAgent(ui.terminal).snapshot())
  assert.match(typed, /\[redacted\]/)
  await ui.press("enter")
  // A computer without a keychain gives a warning in place of the offer.
  if (ui.app.state.dialogs.length > 0) {
    assert.match(ui.screen(), /Save the password\?/)
    await ui.press("n")
  } else {
    assert.match(ui.app.state.notifications.at(0)?.message ?? "", /cannot be saved/)
    await ui.press("escape")
  }
  assert.match(ui.screen(), /● seed +RO/)
  assert.match(ui.screen(), /NORMAL {2}seed {3}READ-ONLY/)
  ui.terminal.resize(160, 50)
  assert.ok(
    ui.screen().includes(`readonly@${hostname}:${port}/${db.name} · PostgreSQL 18.`),
    ui.screen(),
  )
  const [result] = (await ui.app.state.session.connection?.query("SELECT 41 + 1")) ?? []
  assert.deepEqual(result?.rows, [["42"]])
  await expectSessions(1)

  await ui.press("x")
  assert.match(ui.screen(), /○ seed/)
  assert.match(ui.screen(), /not connected/)
  await expectSessions(0)
})

test("explains that the server does not answer", async (t) => {
  const ui = await openInterface()
  t.after(ui.finish)
  await ui.press("j", "enter")
  assert.match(ui.screen(), /Could not connect to down/)
  assert.match(ui.screen(), /refused the connection\./)
})

test("connects with the password of the pgpass file, and leaves nothing open", async () => {
  writeFileSync(pgpass, `${hostname}:${port}:${db.name}:readonly:readonly\n`, { mode: 0o600 })
  const ui = await openInterface()
  await ui.press("enter")
  assert.deepEqual(ui.app.state.dialogs, [])
  assert.match(ui.screen(), /● seed/)
  await ui.finish()
  await expectSessions(0)
})

test("a statement typed on a read-only profile cannot write, even as a role that can", async (t) => {
  const { username, password } = new URL(db.url())
  writeFileSync(pgpass, `${hostname}:${port}:${db.name}:${username}:${password}\n`, { mode: 0o600 })
  const ui = await openInterface()
  t.after(ui.finish)
  await ui.press("G", "enter")
  assert.match(ui.screen(), /● guarded +RO/)
  const orders = db.psql("SELECT count(*) FROM orders")

  await ui.press("g", "5", "i")
  ui.terminal.type("DELETE FROM orders")
  await ui.press("escape")
  // What the key that runs a statement will do (TSQL-52).
  const run = async (sql: string) => {
    ui.app.run(async () => {
      await ui.app.state.session.connection?.query(sql)
    })
    await ui.press()
    const message = ui.app.state.notifications.at(0)?.message ?? ""
    await ui.press("escape")
    return message
  }
  const { text } = ui.app.state.editor.vim.buffer
  assert.equal(text, "DELETE FROM orders")
  assert.equal(
    await run(text),
    "This profile is read-only: cannot execute DELETE in a read-only transaction.",
  )
  assert.match(await run("SET transaction_read_only = off"), /is refused here.*can only read/)
  assert.equal(db.psql("SELECT count(*) FROM orders"), orders)
})

test("creates a profile from the URL of the seed, tests it and saves it", async (t) => {
  const file = join(directory, ".postuisql", "profiles.toml")
  const before = readFileSync(file, "utf8")
  rmSync(pgpass, { force: true })
  const ui = await openInterface()
  t.after(async () => {
    writeFileSync(file, before)
    await ui.finish()
  })
  const tested = async (result: RegExp) => {
    ui.terminal.press("ctrl+t")
    // It ends as soon as the answer is there: the limit only catches a hang.
    for (const start = Date.now(); !result.test(ui.screen()) && Date.now() - start < 60_000; ) {
      await new Promise<void>((resolve) => setTimeout(resolve, 50))
      ui.terminal.settle()
    }
    assert.match(ui.screen(), result)
  }
  const paste = (password: string) =>
    ui.terminal.input(
      `\x1b[200~postgres://readonly:${password}@${hostname}:${port}/${db.name}\x1b[201~`,
    )
  await ui.press("n")
  paste("wr0ng")
  await tested(/The server refused this password/)
  paste("readonly")
  await tested(/The connection works: PostgreSQL 18\./)
  await expectSessions(0)
  await ui.press("enter")
  // A computer without a keychain gives a warning in place of the offer.
  if (ui.app.state.dialogs.length > 0) {
    assert.match(ui.screen(), /Save the password\?/)
    await ui.press("n")
  }
  const added = readFileSync(file, "utf8").slice(before.length)
  assert.match(added, new RegExp(`\\[profiles\\.${db.name}\\]`))
  assert.match(added, /user = "readonly"/)
  assert.doesNotMatch(added, /pass|wr0ng/)
  await ui.press("enter")
  ui.terminal.type("readonly")
  await ui.press("enter")
  if (ui.app.state.dialogs.length > 0) {
    await ui.press("n")
  }
  assert.equal(ui.app.state.profile?.name, db.name)
  await expectSessions(1)
})
