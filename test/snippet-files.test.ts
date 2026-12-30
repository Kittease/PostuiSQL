// Snippets from the interface, on the real files of a project that has no `.postuisql` yet.
import assert from "node:assert/strict"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { type TestContext, test } from "node:test"
import { createTestApp } from "tui"
import { configLocations, systemEnvironment } from "../src/config/paths.ts"
import { createConfigService } from "../src/config/service.ts"
import { createFakeServices } from "../src/core/fakes/index.ts"
import type { Services } from "../src/core/index.ts"
import { createApp } from "../src/ui/app.ts"
import { followDelayMs } from "../src/ui/queries/files.ts"

/** The interface in an empty project, in a home directory of its own. */
async function openProject(t: TestContext, columns: number, rows: number) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "postuisql-")))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const home = join(root, "home")
  const project = join(home, "shop")
  mkdirSync(project, { recursive: true })
  const env = { HOME: home, USERPROFILE: home }
  const config = createConfigService(
    configLocations({ ...systemEnvironment(), cwd: project, env, home }),
  )
  const fakes = createFakeServices()
  const { connections, catalog, data, secrets, clipboard, externalEditor, clock, files } = fakes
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
  const terminal = createTestApp({ columns, rows, view: app.view, keys: app.keys })
  app.start({ redraw: () => terminal.frame.redraw(), stop: () => {}, lend: (work) => work() })
  t.after(() => app.detach())
  const settle = async () => {
    await app.idle()
    terminal.settle()
  }
  const press = async (...keys: string[]) => {
    for (const key of keys) {
      terminal.press(key)
      await settle()
    }
  }
  await settle()
  const pathIn = (scope: "repo" | "user", name: string) =>
    join(scope === "repo" ? project : home, ".postuisql", "queries", `${name}.sql`)
  return {
    app,
    press,
    type: (text: string) => terminal.type(text),
    command: async (line: string) => {
      terminal.press(":")
      terminal.type(line)
      await press("enter")
    },
    /** Lets the app look at the files that other programs changed. */
    look: async () => {
      clock.advance(followDelayMs)
      await new Promise<void>((resolve) => setImmediate(resolve))
      await settle()
    },
    screen: () => terminal.screen().join("\n"),
    text: () => app.state.editor.vim.buffer.text,
    project,
    has: (scope: "repo" | "user", name: string) => existsSync(pathIn(scope, name)),
    read: (scope: "repo" | "user", name: string) => readFileSync(pathIn(scope, name), "utf8"),
    write: (scope: "repo" | "user", name: string, text: string) => {
      mkdirSync(dirname(pathIn(scope, name)), { recursive: true })
      writeFileSync(pathIn(scope, name), text)
    },
  }
}

const header = `-- @title Revenue
-- @param since date = 2026-01-01
-- @chart bar x=month y=revenue
`

for (const [columns, rows] of [
  [80, 24],
  [160, 50],
] as const) {
  test(`a scratch query is saved, changed, renamed and deleted at ${columns}x${rows}`, async (t) => {
    const ui = await openProject(t, columns, rows)
    assert.match(ui.screen(), /No queries yet/)
    await ui.press("g", "5", "i")
    ui.type("select 1;")
    await ui.press("escape")
    assert.ok(!existsSync(join(ui.project, ".postuisql")))

    // The repository is the first choice of the list.
    await ui.command("saveas sales/revenue")
    await ui.press("g", "g", "enter")
    assert.equal(ui.read("repo", "sales/revenue"), "select 1;")
    assert.match(ui.screen(), /5 SQL · sales\/revenue ─/)

    // The header is written by another program, then only the statement is changed here.
    ui.write("repo", "sales/revenue", `${header}select 1;\n`)
    await ui.look()
    assert.equal(ui.text(), `${header}select 1;\n`)
    await ui.press("G", "k", "w", "x", "i")
    ui.type("2")
    await ui.press("escape")
    assert.match(ui.screen(), /sales\/revenue \[\+\]/)
    await ui.command("w")
    assert.equal(ui.read("repo", "sales/revenue"), `${header}select 2;\n`)
    assert.doesNotMatch(ui.screen(), /\[\+\]/)

    // A copy of the user is hidden by the one of the repository.
    ui.write("user", "sales/revenue", "select 'mine';\n")
    await ui.press("g", "4", "G")
    await ui.look()
    assert.match(ui.screen(), /◇ revenue +\+yours/)

    await ui.press("r", "ctrl+u")
    ui.type("costs")
    await ui.press("enter")
    assert.ok(ui.has("repo", "costs") && !ui.has("repo", "sales/revenue"))
    assert.match(ui.screen(), /5 SQL · costs ─/)
    assert.match(ui.screen(), /◇ costs/)

    await ui.press("d", "d", "y")
    assert.ok(!ui.has("repo", "costs") && ui.has("user", "sales/revenue"))
    assert.match(ui.screen(), /5 SQL · scratch ─/)
    assert.doesNotMatch(ui.screen(), /◇ costs/)
    assert.equal(ui.text(), `${header}select 2;\n`)
  })
}

test("a name that leads out of the folder is refused", async (t) => {
  const ui = await openProject(t, 80, 24)
  await ui.command("saveas ../../outside")
  await ui.press("enter")
  assert.match(ui.app.state.notifications.at(0)?.message ?? "", /cannot be a snippet name/)
  assert.ok(!existsSync(join(ui.project, ".postuisql")))
  assert.equal(ui.app.state.open, null)
})
