// Building a report with the keys, on the real files of a project that has no `.postuisql` yet.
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
import { computedField, createFakeServices } from "../src/core/fakes/index.ts"
import type { Services } from "../src/core/index.ts"
import { createApp } from "../src/ui/app.ts"

const size = { columns: 120, rows: 40 }

const profiles = `[profiles.shop]
host = "localhost"
database = "shop"
user = "ada"
`

const snippet = `-- @title Revenue by month
-- @param since date = 2026-01-01
-- @chart bar x=month y=revenue
SELECT month, revenue FROM revenue WHERE day >= :since
`

/** A project with a profile and a snippet, in a home directory of its own. */
function createProject(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "postuisql-")))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const home = join(root, "home")
  const project = join(home, "shop")
  const repo = join(project, ".postuisql")
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(repo, path)), { recursive: true })
    writeFileSync(join(repo, path), text)
  }
  write("profiles.toml", profiles)
  write("queries/sales/revenue.sql", snippet)

  /** Starts the interface as a new process would: nothing is left from another one. */
  async function start() {
    const fakes = createFakeServices()
    fakes.shop.respond("SELECT month, revenue FROM revenue WHERE day >= $1", {
      fields: [computedField("month", 25), computedField("revenue", 1700)],
      rows: [
        ["May", "10"],
        ["June", "20"],
      ],
    })
    for (const n of ["1", "2", "3"]) {
      fakes.shop.respond(`select ${n} as n`, { fields: [computedField("n", 23)], rows: [[n]] })
    }
    const { connections, catalog, data, secrets, clipboard, externalEditor, clock, files } = fakes
    const env = { HOME: home, USERPROFILE: home }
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
    const terminal = createTestApp({ ...size, view: app.view, keys: app.keys })
    app.start({ redraw: () => terminal.frame.redraw(), stop: () => {}, lend: (work) => work() })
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
    await press("enter")
    return {
      app,
      press,
      type: (text: string) => terminal.type(text),
      paste: (text: string) => terminal.input(`\x1b[200~${text}\x1b[201~`),
      screen: () => terminal.screen().join("\n"),
      blocks: () => app.state.report.opened?.written() ?? [],
      open: async (name: string) => {
        terminal.press(":")
        terminal.type(`report ${name}`)
        await press("enter")
      },
    }
  }
  return {
    start,
    write,
    file: (name: string) => join(repo, "reports", `${name}.toml`),
    read: (name: string) => readFileSync(join(repo, "reports", `${name}.toml`), "utf8"),
    home,
  }
}

type Interface = Awaited<ReturnType<ReturnType<typeof createProject>["start"]>>

/** Creates a report with `R`. */
async function create(ui: Interface, name: string): Promise<void> {
  await ui.press("g", "4", "R")
  ui.type(name)
  await ui.press("enter")
}

/** Adds a block that shows one number. */
async function addNumber(ui: Interface, title: string, n: number): Promise<void> {
  await ui.press("a", "enter")
  ui.type(`select ${n} as n`)
  await ui.press("tab")
  ui.type(title)
  // The type starts on table, and value is the one before.
  await ui.press("tab", "h", "tab", "tab")
  ui.type("n")
  await ui.press("enter")
}

const layoutOf = (ui: Interface) =>
  ui.blocks().map(({ title, row, width }) => `${title} ${row}/${width}`)

test("a report built with the keys is the same after a restart", async (t) => {
  const project = createProject(t)
  const ui = await project.start()
  await create(ui, "sales")
  assert.equal(project.read("sales"), 'title = "sales"\n')
  assert.match(ui.screen(), /6 Report · sales/)
  assert.match(ui.screen(), /This report has no block to show/)

  // A snippet brings its chart, and the parameter is asked for.
  await ui.press("a", "j", "enter")
  assert.match(ui.screen(), /Snippet +‹ sales\/revenue ›/)
  assert.match(ui.screen(), /› Chart +‹ bar ›/)
  await ui.press("enter")
  assert.match(ui.screen(), /since \(date\) +2026-01-01/)
  await ui.press("ctrl+u")
  ui.type("2026-05-01")
  await ui.press("enter")

  // SQL of its own keeps its lines.
  await ui.press("a", "enter")
  ui.paste('select 1 as n -- "all"')
  await ui.press("tab")
  ui.type("Orders")
  await ui.press("tab", "h", "tab", "tab")
  ui.type("n")
  await ui.press("tab", "tab")
  ui.type("2")
  await ui.press("enter")
  await addNumber(ui, "Two", 2)
  await ui.press("K", ">", ">", "H")
  assert.deepEqual(layoutOf(ui), ["Revenue by month 1/1", "Two 2/3", "Orders 2/1"])

  assert.equal(
    project.read("sales"),
    `title = "sales"

[params]
since = "2026-05-01"

[[blocks]]
title = "Revenue by month"
query = "queries/sales/revenue.sql"
type = "bar"
x = "month"
y = ["revenue"]
row = 1
width = 1

[[blocks]]
title = "Two"
sql = "select 2 as n"
type = "value"
y = ["n"]
row = 2
width = 3

[[blocks]]
title = "Orders"
sql = "select 1 as n -- \\"all\\""
type = "value"
y = ["n"]
decimals = 2
row = 2
width = 1
`,
  )

  const again = await project.start()
  await again.open("sales")
  assert.match(again.screen(), /since \(date\) +2026-05-01/)
  await again.press("enter")
  assert.deepEqual(again.blocks(), ui.blocks())
  assert.deepEqual(again.app.state.report.opened?.params, ui.app.state.report.opened?.params)
  const boxes = (screen: string) => screen.split("\n").slice(1, 36)
  await again.press("j")
  await ui.press("r")
  assert.deepEqual(boxes(again.screen()), boxes(ui.screen()))
})

test("moving blocks changes their rows, widths and order in the file, and nothing else", async (t) => {
  const project = createProject(t)
  const block = (title: string, n: number, row: number) =>
    `# About ${title}\n[[blocks]]\ntitle = "${title}"\nsql = "select ${n} as n" # short\ntype = "value"\ny = "n"\nrow = ${row}\n`
  project.write(
    "reports/numbers.toml",
    `# Shown on Mondays\nrefresh = "1h"\n\n${block("A", 1, 1)}\n${block("B", 2, 1)}\n${block("C", 3, 2)}`,
  )
  const ui = await project.start()
  await ui.open("numbers")
  const steps: [string, string[]][] = [
    ["L", ["B 1/1", "A 1/1", "C 2/1"]],
    [">", ["B 1/1", "A 1/2", "C 2/1"]],
    ["2 >", ["B 1/1", "A 1/4", "C 2/1"]],
    ["<", ["B 1/1", "A 1/3", "C 2/1"]],
    ["J", ["B 1/1", "A 2/3", "C 3/1"]],
    ["J", ["B 1/1", "C 2/1", "A 2/3"]],
    ["H", ["B 1/1", "A 2/3", "C 2/1"]],
    ["9 K", ["A 1/3", "B 2/1", "C 3/1"]],
  ]
  for (const [keys, layout] of steps) {
    await ui.press(...keys.split(" "))
    assert.deepEqual(layoutOf(ui), layout, keys)
    const other = await project.start()
    await other.open("numbers")
    assert.deepEqual(layoutOf(other), layout, `${keys}, read again`)
  }
  const moved = (title: string, n: number, row: number, width = "") =>
    block(title, n, row).replace(/\n$/, `\n${width}`)
  assert.equal(
    project.read("numbers"),
    `# Shown on Mondays\nrefresh = "1h"\n\n${moved("A", 1, 1, "width = 3\n")}\n${block("B", 2, 2)}\n${block("C", 3, 3)}`,
  )
})

test("removing the last block leaves a valid report without blocks", async (t) => {
  const project = createProject(t)
  const ui = await project.start()
  await create(ui, "one")
  await addNumber(ui, "One", 1)
  assert.match(project.read("one"), /\[\[blocks\]\]/)
  await ui.press("d", "d", "y")
  assert.equal(project.read("one"), 'title = "one"\n')
  assert.match(ui.screen(), /This report has no block to show/)
  const again = await project.start()
  await again.open("one")
  assert.deepEqual(again.app.state.notifications, [])
  assert.deepEqual(again.blocks(), [])
  // It takes blocks again.
  await addNumber(again, "Two", 2)
  assert.deepEqual(layoutOf(again), ["Two 1/1"])
})

test("the scope of the form decides the file", async (t) => {
  const project = createProject(t)
  const ui = await project.start()
  await ui.press("g", "4", "R")
  ui.type("mine")
  await ui.press("tab", "l", "enter")
  assert.equal(existsSync(project.file("mine")), false)
  const own = join(project.home, ".postuisql", "reports", "mine.toml")
  assert.equal(readFileSync(own, "utf8"), 'title = "mine"\n')
  await addNumber(ui, "One", 1)
  assert.match(readFileSync(own, "utf8"), /select 1 as n/)
})

test("a name that no file can have is refused, and the form keeps it", async (t) => {
  const project = createProject(t)
  const ui = await project.start()
  await create(ui, "a/b")
  assert.match(ui.screen(), /The report was not created\. a\/b cannot be a report name\./)
  assert.match(ui.screen(), /Name +a\/b/)
  await ui.press("ctrl+u")
  ui.type("ab")
  await ui.press("enter")
  assert.equal(project.read("ab"), 'title = "ab"\n')
})

test("a file that was changed meanwhile is not overwritten", async (t) => {
  const project = createProject(t)
  const ui = await project.start()
  await create(ui, "shared")
  await addNumber(ui, "One", 1)
  await addNumber(ui, "Two", 2)
  const changed = project.read("shared").replace('"Two"', '"By hand"')
  project.write("reports/shared.toml", changed)
  await ui.press("K")
  assert.match(ui.screen(), /The report was not saved: its file has changed/)
  assert.equal(project.read("shared"), changed)
  assert.deepEqual(layoutOf(ui), ["One 1/1", "Two 2/1"])
  // What the screen does not change can have changed.
  await ui.press("escape")
  await ui.open("shared")
  project.write("reports/shared.toml", `# Ours\n${changed.replace("shared", "Shared numbers")}`)
  await ui.press("j", "K")
  assert.deepEqual(layoutOf(ui), ["One 1/1", "By hand 1/1"])
  assert.match(project.read("shared"), /^# Ours\ntitle = "Shared numbers"\n/)
})
