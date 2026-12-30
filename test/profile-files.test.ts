// The form of a profile on the real files, in a project that has no `.postuisql` directory yet.
import assert from "node:assert/strict"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { type TestContext, test } from "node:test"
import { createTestApp } from "tui"
import { configLocations, systemEnvironment } from "../src/config/paths.ts"
import { createConfigService } from "../src/config/service.ts"
import { createFakeServices } from "../src/core/fakes/index.ts"
import type { Services } from "../src/core/index.ts"
import { createApp } from "../src/ui/app.ts"

const secret = "s3cr3t-pw"
const url = `postgres://ada:${secret}@db.example.com:5433/sales?sslmode=require`

/** Opens the interface in a new project, on real files and a keychain in memory. */
async function openProject(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "postuisql-")))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const home = join(root, "home")
  const project = join(home, "sales")
  mkdirSync(project, { recursive: true })
  const env = { HOME: home, USERPROFILE: home }
  const fakes = createFakeServices()
  const { connections, catalog, data, secrets, clipboard, externalEditor, clock, files } = fakes
  const config = createConfigService(
    configLocations({ ...systemEnvironment(), cwd: project, env, home }),
  )
  const services: Services = {
    connections,
    catalog,
    data,
    config,
    secrets,
    clipboard,
    externalEditor,
    clock,
    files,
  }
  const app = createApp(services, "dark", await config.settings())
  const terminal = createTestApp({ columns: 80, rows: 24, view: app.view, keys: app.keys })
  app.start({ redraw: () => terminal.frame.redraw(), stop: () => {}, lend: (work) => work() })
  const press = async (...keys: string[]) => {
    for (const key of keys) {
      terminal.press(key)
    }
    await app.idle()
    terminal.settle()
  }
  await press()
  return {
    app,
    secrets,
    press,
    paste: (text: string) => terminal.input(`\x1b[200~${text}\x1b[201~`),
    screen: () => terminal.screen().join("\n"),
    repo: join(project, ".postuisql", "profiles.toml"),
    user: join(home, ".postuisql", "profiles.toml"),
  }
}

test("the scope of the form decides the file, which is created when it is missing", async (t) => {
  const { press, paste, screen, repo, user, secrets } = await openProject(t)
  await press("n")
  paste(url)
  // Nothing is in the repository yet: the user scope is proposed, and shift+tab goes to it.
  assert.match(screen(), /Save in +‹ your home directory/)
  await press("shift+tab", "l")
  assert.match(screen(), /Save in +‹ the repository \(…[/\\]sales[/\\]\.postuisql\)/)
  await press("enter")
  assert.match(screen(), /Save the password\?/)
  assert.equal(
    readFileSync(repo, "utf8"),
    `[profiles.sales]
host = "db.example.com"
port = 5433
database = "sales"
user = "ada"
sslmode = "require"
read_only = false
`,
  )
  assert.equal(existsSync(user), false)
  await press("enter")
  assert.equal(await secrets.get({ scope: "repo", name: "sales" }), secret)
  assert.doesNotMatch(readFileSync(repo, "utf8"), /s3cr/)

  await press("n")
  paste(url.replace("/sales", "/mine"))
  await press("shift+tab", "l", "enter")
  await press("n")
  assert.match(readFileSync(user, "utf8"), /^\[profiles\.mine\]/)
  assert.doesNotMatch(readFileSync(user, "utf8"), /s3cr|sales/)
  assert.doesNotMatch(readFileSync(repo, "utf8"), /mine/)
})

test("an edit, a move to the other scope and a deletion change the files", async (t) => {
  const { press, paste, screen, repo, user } = await openProject(t)
  await press("n")
  paste("postgres://ada@db/sales")
  await press("enter")
  await press("e")
  paste("postgres://eve@db/sales")
  await press("enter")
  assert.match(readFileSync(user, "utf8"), /user = "eve"/)
  await press("e", "end", "2", "shift+tab", "l", "enter")
  assert.match(readFileSync(repo, "utf8"), /^\[profiles\.sales2\]/)
  assert.doesNotMatch(readFileSync(user, "utf8"), /sales/)
  await press("d", "d")
  await press("y")
  assert.doesNotMatch(readFileSync(repo, "utf8"), /sales/)
  assert.match(screen(), /No profiles yet/)
})
