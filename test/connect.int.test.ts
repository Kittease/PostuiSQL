// Opens the interface on the real services: profiles in files, the keychain of the system, and a
// copy of the seed.
import assert from "node:assert/strict"
import { readFileSync, rmSync, writeFileSync } from "node:fs"
import { test } from "node:test"
import { createAgent } from "tui/agent"
import { createTestDatabase } from "./helpers/db.ts"
import { createTestProject } from "./helpers/interface.ts"
import { closedPort } from "./helpers/servers.ts"

const db = createTestDatabase()
const other = createTestDatabase()

const { hostname, port } = new URL(db.url())
const profile = (name: string, serverPort: number | string, user = "readonly") =>
  `[profiles.${name}]\nhost = "${hostname}"\nport = ${serverPort}\ndatabase = "${db.name}"\nuser = "${user}"\nread_only = true\n`
const project = createTestProject(
  // The role of the last one can write: only the profile prevents it.
  profile("seed", port) +
    profile("down", await closedPort()) +
    profile("guarded", port, "postuisql"),
)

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
  const ui = await project.open()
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
  // The refusal is in the last messages, without the password that was typed.
  await ui.press("g", "<")
  assert.match(ui.screen(), /Could not connect to seed\. The server refused this password/)
  assert.doesNotMatch(ui.screen(), /wr0ng/)
  await ui.press("q")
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
  const ui = await project.open()
  t.after(ui.finish)
  await ui.press("j", "enter")
  assert.match(ui.screen(), /Could not connect to down/)
  assert.match(ui.screen(), /refused the connection\./)
  await ui.press("escape", "g", "<")
  assert.match(ui.screen(), /\d\d:\d\d:\d\d {2}Could not connect to down\. /)
})

test("connects with the password of the pgpass file, and leaves nothing open", async () => {
  writeFileSync(project.pgpass, `${hostname}:${port}:${db.name}:readonly:readonly\n`, {
    mode: 0o600,
  })
  const ui = await project.open()
  await ui.press("enter")
  assert.deepEqual(ui.app.state.dialogs, [])
  assert.match(ui.screen(), /● seed/)
  await ui.finish()
  await expectSessions(0)
})

test("a statement typed on a read-only profile cannot write, even as a role that can", async (t) => {
  const { username, password } = new URL(db.url())
  writeFileSync(project.pgpass, `${hostname}:${port}:${db.name}:${username}:${password}\n`, {
    mode: 0o600,
  })
  const ui = await project.open()
  t.after(ui.finish)
  await ui.press("G", "enter")
  assert.match(ui.screen(), /● guarded +RO/)
  const orders = db.psql("SELECT count(*) FROM orders")

  await ui.press("g", "5", "i")
  ui.terminal.type("DELETE FROM orders")
  // The first one can only close the suggestions.
  await ui.press("escape", "escape")
  const run = async () => {
    await ui.press("enter")
    const message = ui.app.state.notifications.at(0)?.message ?? ""
    await ui.press("escape")
    return message
  }
  const { text } = ui.app.state.editor.vim.buffer
  assert.equal(text, "DELETE FROM orders")
  assert.equal(
    await run(),
    "This profile is read-only: cannot execute DELETE in a read-only transaction.",
  )
  await ui.press("c", "c")
  ui.terminal.type("SET transaction_read_only = off")
  await ui.press("escape", "escape")
  assert.match(await run(), /is refused here.*can only read/)
  assert.equal(db.psql("SELECT count(*) FROM orders"), orders)
})

test("creates a profile from the URL of the seed, tests it and saves it", async (t) => {
  const file = project.profiles
  const before = readFileSync(file, "utf8")
  rmSync(project.pgpass, { force: true })
  const ui = await project.open()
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
})

test("goes to another database of the server with the same password, and back", async (t) => {
  // It has no line for the other database: only the password of the connection can open it.
  writeFileSync(project.pgpass, `${hostname}:${port}:${db.name}:readonly:readonly\n`, {
    mode: 0o600,
  })
  other.psql("CREATE TABLE public.only_here (id integer PRIMARY KEY)")
  const ui = await project.open()
  t.after(ui.finish)
  const command = async (line: string) => {
    ui.terminal.press(":")
    ui.terminal.type(line)
    await ui.press("enter")
  }
  // What the Schema panel shows.
  const tables = () => {
    const { snapshot, list } = ui.app.state.schema
    return {
      database: snapshot?.database,
      own: list.items.some(({ label }) => label === "only_here"),
    }
  }
  await ui.press("enter")
  assert.deepEqual(tables(), { database: db.name, own: false })

  await command("db")
  assert.match(ui.screen(), /\(current\)/)
  ui.terminal.press("/")
  ui.terminal.type(other.name)
  await ui.press("enter", "enter")
  assert.deepEqual(ui.app.state.dialogs, [])
  assert.deepEqual(tables(), { database: other.name, own: true })
  ui.terminal.resize(160, 50)
  assert.ok(ui.screen().includes(`seed/${other.name}`), ui.screen())
  await expectSessions(0)

  await command(`db ${db.name}`)
  assert.deepEqual(tables(), { database: db.name, own: false })

  other.psql(`REVOKE CONNECT ON DATABASE ${other.name} FROM PUBLIC`)
  await command(`db ${other.name}`)
  // Without the borders, as the sentence is on two lines.
  const prose = ui.screen().replace(/[│\s]+/g, " ")
  assert.ok(prose.includes(`permission denied for database "${other.name}"`), prose)
  await ui.press("escape")
  assert.deepEqual(tables(), { database: db.name, own: false })
  assert.equal(ui.app.state.session.connection?.closed, false)
  await expectSessions(1)
})
