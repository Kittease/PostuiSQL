import assert from "node:assert/strict"
import { globSync, mkdirSync, mkdtempSync, rmSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, describe, test } from "node:test"
import { openUiTest, type UiTest } from "../../../test/helpers/ui.ts"
import { createFileService } from "../../config/file-service.ts"
import { systemEnvironment } from "../../config/paths.ts"
import { createFakeServices, type FakeServices } from "../../core/fakes/index.ts"
import { themeNames } from "../../core/index.ts"
import { Secret } from "../../pg/secret.ts"
import { focusPanel, openObject } from "../actions.ts"
import { confirm } from "../components/dialog.ts"
import { openSample } from "../demo.ts"
import { openTable } from "../open-table.ts"
import { connectToServer } from "../session.ts"
import { themes } from "../theme.ts"
import { writeAge, writeOutcome } from "./draw.ts"
import { type HistoryEntry, historyLimits, readEntries, writeEntry } from "./entries.ts"
import { historyPath } from "./record.ts"

// Update the snapshots with: node --test --test-update-snapshots src/ui/history/history.test.ts
const asText = { serializers: [(value: string) => value] }

const sizes = [
  [80, 24],
  [160, 50],
] as const

const local = { scope: "repo", name: "shop-local" } as const
const production = { scope: "user", name: "shop-prod" } as const

interface Options {
  readonly services?: FakeServices
  readonly columns?: number
  readonly rows?: number
  /** Which profile of the sample to connect to, or null for none. */
  readonly profile?: number | null
}

/** The app on the SQL panel, connected to a sample profile. */
async function open(options: Options = {}): Promise<UiTest> {
  const { services = createFakeServices(), columns = 80, rows = 24, profile = 0 } = options
  const ui = openUiTest({ columns, rows, services })
  await ui.settle()
  if (profile !== null) {
    ui.press("g", "g", ...Array<string>(profile).fill("j"), "enter")
    await ui.settle()
  }
  return ui
}

async function press(ui: UiTest, ...keys: string[]): Promise<void> {
  ui.press(...keys)
  await ui.settle()
}

async function command(ui: UiTest, line: string): Promise<void> {
  ui.press(":")
  ui.terminal.type(line)
  await press(ui, "enter")
}

/** Runs every statement of a text. */
async function runAll(ui: UiTest, sql: string): Promise<void> {
  ui.update((state) => {
    openObject(state, { kind: "query", title: "test" }, sql)
    focusPanel(state, "sql")
  })
  await command(ui, "run")
}

const messages = (ui: UiTest) => ui.app.state.notifications.map(({ message }) => message)
const text = (ui: UiTest) => ui.app.state.editor.vim.buffer.text
const hints = (ui: UiTest) => ui.terminal.screen().at(-1)?.trim() ?? ""

/** What was sent, each text once: the fake sends a query again for each window of its rows. */
const sent = (ui: UiTest) => [...new Set(ui.services.connections.current?.statements)]

/** The box of the history, without the panels behind it, which are not its concern. */
function overlay(ui: UiTest): string {
  const lines = ui.terminal.screen()
  const top = lines.findIndex((line) => line.includes("╭─ History of"))
  const left = lines[top]?.indexOf("╭─ History of") ?? 0
  const width = (lines[top]?.indexOf("╮", left) ?? 0) + 1 - left
  const cut = lines.slice(top).map((line) => line.slice(left, left + width))
  return cut.slice(0, cut.findIndex((line) => line.startsWith("╰")) + 1).join("\n")
}

/** What the file of a profile has. */
function saved(services: FakeServices, profile: typeof local | typeof production = local) {
  return readEntries(services.files.contents.get(historyPath(services, profile)) ?? "")
}

const historyFiles = ({ files }: FakeServices) =>
  [...files.contents.keys()].filter((path) => path.includes("history"))

const statements = (entries: readonly HistoryEntry[]) => entries.map(({ sql }) => sql)

/** The statements that the history shows, as they are on the screen. */
function shown(ui: UiTest): readonly string[] {
  const { picker } = ui.app.state.history
  return picker === null ? [] : picker.list.items.map(({ label }) => label)
}

/** Services whose history already has statements, one each hour, the last one an hour ago. */
function withHistory(sqls: readonly string[]): FakeServices {
  const services = createFakeServices()
  const now = services.clock.now()
  const lines = sqls.map((sql, index) => {
    const at = now - (sqls.length - index) * 3_600_000
    return writeEntry({ at, durationMs: 12, outcome: "done", detail: "SELECT", sql })
  })
  services.files.contents.set(historyPath(services, local), lines.join(""))
  return services
}

for (const [columns, rows] of sizes) {
  test(`at ${columns}x${rows}, the history, a filter and nothing that matches`, async (t) => {
    const services = withHistory([
      "select '漢字 🎉' as wide",
      "select id, total,\n       status\nfrom orders\nwhere status = 'paid'\norder by id;",
      ...Array.from({ length: 60 }, (_, index) => `select ${index} from customers`),
    ])
    const ui = await open({ services, columns, rows })
    await runAll(ui, "select id from orders;\nselect nope from ordrs")
    ui.advance(5_000)
    await press(ui, "escape")
    await command(ui, "history")
    t.assert.snapshot(overlay(ui), asText)
    ui.terminal.type("paid")
    t.assert.snapshot(overlay(ui), asText)
    ui.terminal.type("?")
    t.assert.snapshot(overlay(ui), asText)
  })
}

describe("what is recorded", () => {
  test("each statement, with its time, duration and outcome", async () => {
    const services = createFakeServices()
    services.shop.respond("delete from customers where id = 1", { command: "DELETE 1" })
    const ui = await open({ services })
    const at = services.clock.now()
    await runAll(ui, "delete from customers\nwhere id = 1;\nselect * from ordrs;\nselect 1")
    assert.deepEqual(saved(services), [
      {
        at,
        durationMs: 0,
        outcome: "done",
        detail: "DELETE 1",
        sql: "delete from customers\nwhere id = 1",
      },
      {
        at,
        durationMs: 0,
        outcome: "failed",
        detail: 'relation "ordrs" does not exist',
        sql: "select * from ordrs",
      },
    ])
  })

  test("a statement that was cancelled, with the time it took", async () => {
    const services = createFakeServices()
    const ui = await open({ services })
    ui.update((state) => {
      openObject(state, { kind: "query", title: "test" }, "select id from orders; select 2")
      focusPanel(state, "sql")
    })
    services.connections.current?.pause()
    ui.press(":", "r", "u", "n", "enter")
    await new Promise<void>((resolve) => setImmediate(resolve))
    ui.advance(1500)
    await press(ui, "ctrl+c")
    const [only, ...others] = saved(services)
    assert.deepEqual(others, [])
    assert.equal(only?.outcome, "cancelled")
    assert.equal(only.durationMs, 1500)
    assert.equal(only.sql, "select id from orders")
  })

  test("statements of a read-only profile, apart from those of another one", async () => {
    const services = createFakeServices()
    const ui = await open({ services })
    await runAll(ui, "select 1")
    ui.update((state) => focusPanel(state, "profiles"))
    await press(ui, "g", "g", "j", "j", "enter")
    assert.equal(ui.app.state.profile?.readOnly, true)
    await runAll(ui, "select 2")
    assert.deepEqual(statements(saved(services)), ["select 1"])
    assert.deepEqual(statements(saved(services, production)), ["select 2"])
    await command(ui, "history")
    assert.deepEqual(shown(ui), ["select 2"])
  })

  test("nothing that was declined, nor what has a password", async () => {
    const services = createFakeServices()
    const ui = await open({ services })
    await runAll(ui, "delete from orders")
    await press(ui, "n")
    await runAll(ui, "alter role ada password 'hunter2'")
    await runAll(ui, `select '${"x".repeat(100_000)}'`)
    assert.deepEqual(historyFiles(services), [])
  })

  test("the names of the parameters, and never their values", async () => {
    const services = createFakeServices()
    const ui = await open({ services })
    const { data } = services
    const failures = ['invalid input: "hunter2"', "relation is missing", null]
    data.open = (connection, _sql, _params, options) => {
      const failure = failures.shift() ?? null
      return failure === null
        ? Object.getPrototypeOf(data).open.call(data, connection, "select 1", [], options)
        : Promise.reject(new Error(failure))
    }
    const sql = "update users set password = :secret"
    for (const _ of [1, 2, 3]) {
      ui.update((state) => {
        openObject(state, { kind: "query", title: "test" }, `${sql} where id = 1`)
        focusPanel(state, "sql")
      })
      await press(ui, "enter")
      ui.press("ctrl+u")
      ui.terminal.type("hunter2")
      await press(ui, "enter")
    }
    assert.deepEqual(
      saved(services).map(({ outcome, detail }) => [outcome, detail]),
      [
        ["failed", ""],
        ["failed", "relation is missing"],
        ["done", "SELECT"],
      ],
    )
    assert.ok(statements(saved(services)).every((one) => one === `${sql} where id = 1`))
    assert.doesNotMatch(JSON.stringify([...services.files.contents]), /hunter2/)
  })

  test("a table that is opened and a statement run again, but not the rows read after", async () => {
    const services = createFakeServices()
    const ui = await open({ services })
    openTable(ui.app, { schema: "public", name: "orders" })
    await ui.settle()
    const sql = "SELECT * FROM public.orders"
    assert.deepEqual(statements(saved(services)), [sql])
    await press(ui, "G")
    ui.advance(1_000)
    await ui.settle()
    assert.deepEqual(statements(saved(services)), [sql])
    await press(ui, "R")
    assert.deepEqual(statements(saved(services)), [sql, sql])
    await command(ui, "history")
    assert.deepEqual(shown(ui), [sql])
    await press(ui, "enter")
    // The rows were those of the table. The statement was not run again.
    assert.ok(ui.app.state.grid === null)
    assert.equal(text(ui), sql)
    assert.equal(saved(services).length, 2)
  })

  test("nothing on a connection from a URL, which has no profile", async () => {
    const services = createFakeServices()
    const ui = await open({ services, profile: null })
    const target = {
      host: "db.internal",
      port: 5432,
      database: "shop",
      user: "ada",
      sslMode: "prefer",
      sslRootCert: null,
      readOnly: false,
    } as const
    ui.app.run(() =>
      connectToServer(ui.app, {
        target,
        password: new Secret("hunter2"),
        options: {},
        warnings: [],
      }),
    )
    await ui.settle()
    await runAll(ui, "select 1")
    assert.equal(sent(ui).length, 1)
    assert.deepEqual(historyFiles(services), [])
    ui.advance(5_000)
    await command(ui, "history")
    assert.match(messages(ui).at(0) ?? "", /^A connection from a URL has no history\./)
    assert.equal(ui.app.state.history.picker, null)
  })

  test("a history that cannot be written is told once, and the statements run", async () => {
    const services = createFakeServices()
    services.files.appendText = () => Promise.reject(new Error("The disk is full."))
    const ui = await open({ services })
    await runAll(ui, "select 1; select 2")
    await runAll(ui, "select 3")
    const told = "The history of shop-local is not saved. The disk is full."
    assert.equal(messages(ui).filter((message) => message === told).length, 1)
    assert.equal(sent(ui).length, 3)
  })
})

test("a history that is too long loses its oldest statements", async () => {
  const { statements: most } = historyLimits
  const services = withHistory(Array.from({ length: most + 50 }, (_, index) => `select ${index}`))
  const ui = await open({ services })
  await runAll(ui, "select 'new'")
  const after = statements(saved(services))
  assert.equal(after.length, most)
  assert.equal(after[0], "select 51")
  assert.equal(after.at(-1), "select 'new'")
  // The size is only checked now and then: the file does not grow without end.
  await runAll(ui, "select 'more';".repeat(99))
  assert.equal(saved(services).length, most + 99)
  await runAll(ui, "select 'last'")
  assert.equal(saved(services).length, most)
  assert.equal(statements(saved(services)).at(-1), "select 'last'")
})

describe("in the files of the user", () => {
  const root = mkdtempSync(join(tmpdir(), "postuisql-"))
  after(() => rmSync(root, { recursive: true, force: true }))

  /** Services on the disk, as those of a computer where PostuiSQL starts in a repository. */
  function onDisk(repository: string): FakeServices {
    const services = createFakeServices()
    const user = join(root, "home", ".postuisql")
    const repo = join(root, repository, ".postuisql")
    mkdirSync(repo, { recursive: true })
    Object.assign(services.config, { directories: { user, repo, state: join(user, "state") } })
    Object.assign(services.files, createFileService(systemEnvironment()))
    return services
  }

  /** What the history has when the interface opens again. */
  async function reopened(repository: string, profile: number): Promise<readonly string[]> {
    const ui = await open({ services: onDisk(repository), profile })
    await command(ui, "history")
    const found = shown(ui)
    ui.app.detach()
    return found
  }

  test("survives a restart, for each profile, and leaves the repository alone", async () => {
    for (const [repository, profile, sql] of [
      ["shop", 0, "select 'local'"],
      ["shop", 1, "select 'staging'"],
      ["shop", 2, "select 'read-only'"],
      ["other", 0, "select 'other repository'"],
    ] as const) {
      const ui = await open({ services: onDisk(repository), profile })
      await runAll(ui, sql)
      ui.app.detach()
    }
    assert.deepEqual(await reopened("shop", 0), ["select 'local'"])
    assert.deepEqual(await reopened("shop", 1), ["select 'staging'"])
    assert.deepEqual(await reopened("shop", 2), ["select 'read-only'"])
    assert.deepEqual(await reopened("other", 0), ["select 'other repository'"])
    // The profile of the user is the same one in every repository.
    assert.deepEqual(await reopened("other", 2), ["select 'read-only'"])
    assert.deepEqual(globSync("{shop,other}/.postuisql/**/*", { cwd: root }), [])
    assert.equal(globSync("home/.postuisql/state/history/*.jsonl", { cwd: root }).length, 4)
  })

  test("clearing it loses nothing that another PostuiSQL adds after", async () => {
    const mine = await open({ services: onDisk("both") })
    const other = await open({ services: onDisk("both") })
    await runAll(mine, "select 'mine'")
    await runAll(other, "select 'before'")
    await command(mine, "history")
    await press(mine, "ctrl+l")
    await runAll(other, "select 'while it asks'")
    await press(mine, "y")
    await runAll(other, "select 'after'")
    await runAll(mine, "select 'mine again'")
    mine.app.detach()
    other.app.detach()
    assert.deepEqual(await reopened("both", 0), ["select 'mine again'", "select 'after'"])
  })

  test("only their owner can read them, also once cut", {
    skip: process.platform === "win32",
  }, async () => {
    const services = onDisk("long")
    const path = historyPath(services, local)
    const entry = {
      at: 1,
      durationMs: 1,
      outcome: "done",
      detail: "SELECT",
      sql: "select 1",
    } as const
    await services.files.writeText(path, writeEntry(entry).repeat(historyLimits.statements + 5))
    const ui = await open({ services })
    await runAll(ui, "select 2")
    const text = (await services.files.readText(path)) ?? ""
    assert.equal(readEntries(text).length, historyLimits.statements)
    assert.equal(statSync(path).mode & 0o777, 0o600)
  })
})

describe("the list", () => {
  test("has each statement once, as it was run last, the newest first", async () => {
    const services = withHistory(["select 1", "select  2", "select 1", "select\n2", "select 3"])
    const ui = await open({ services })
    await command(ui, "history")
    assert.deepEqual(shown(ui), ["select 3", "select 2", "select 1"])
    await press(ui, "down", "enter")
    assert.equal(text(ui), "select\n2")
  })

  test("filters as you type, and starts again from the newest", async () => {
    const services = withHistory(["select a\nfrom orders", "SELECT b", "select c from orders"])
    const ui = await open({ services })
    await command(ui, "history")
    assert.equal(shown(ui).length, 3)
    const steps = ["f", "fr", "fro"]
    for (const typed of steps) {
      ui.terminal.type(typed.slice(-1))
      assert.deepEqual(shown(ui), ["select c from orders", "select a from orders"], typed)
    }
    ui.press("down")
    ui.press("ctrl+u")
    assert.equal(shown(ui).length, 3)
    assert.equal(ui.app.state.history.picker?.list.cursor, 0)
    // A capital letter only finds capital letters.
    ui.terminal.type("SEL")
    assert.deepEqual(shown(ui), ["SELECT b"])
    ui.press("ctrl+w")
    ui.terminal.input("\x1b[200~a\n  from\x1b[201~")
    assert.deepEqual(shown(ui), ["select a from orders"])
    ui.press("backspace")
    assert.equal(ui.app.state.history.picker?.pattern, "a fro")
  })

  test("digits and letters are text, and the arrows move", async () => {
    const services = withHistory(Array.from({ length: 30 }, (_, index) => `select ${index}`))
    const ui = await open({ services })
    await command(ui, "history")
    const cursor = () => ui.app.state.history.picker?.list.cursor
    ui.press("down", "ctrl+n", "down", "up", "ctrl+p")
    assert.equal(cursor(), 1)
    ui.press("pagedown")
    assert.ok((cursor() ?? 0) > 3)
    ui.press("pageup")
    assert.equal(cursor(), 1)
    ui.press("1", "2")
    assert.deepEqual(shown(ui), ["select 12"])
    assert.equal(
      hints(ui),
      "Enter use · Down Up move · Ctrl+y copy · Ctrl+x drop · Ctrl+l wipe · Esc close",
    )
    ui.terminal.resize(160, 50)
    assert.equal(
      hints(ui),
      "Enter put in the SQL panel · Down Up move · Ctrl+y copy · Ctrl+x delete · Ctrl+l delete all · Esc close",
    )
  })

  test("Escape, Ctrl+c and Backspace on an empty filter close it and change nothing", async () => {
    for (const key of ["escape", "ctrl+c", "backspace"]) {
      const ui = await open({ services: withHistory(["select 1"]) })
      const before = ui.screen()
      await command(ui, "history")
      assert.match(ui.screen(), /History of shop-local/)
      await press(ui, key)
      assert.equal(ui.screen(), before)
      assert.equal(ui.app.state.searching, null)
    }
  })

  test("Enter does nothing when nothing matches", async () => {
    const ui = await open({ services: withHistory(["select 1"]) })
    await command(ui, "history")
    ui.terminal.type("nope")
    await press(ui, "enter")
    assert.match(ui.screen(), /No statement matches/)
  })

  test("needs a connection, and a statement", async () => {
    const ui = await open({ profile: null })
    await command(ui, "history")
    assert.match(messages(ui).at(0) ?? "", /^Each profile has its own history\. Press Enter on/)
    const connected = await open()
    await command(connected, "history")
    assert.deepEqual(messages(connected), ["No statement was run on shop-local yet."])
    assert.equal(connected.app.state.history.picker, null)
  })

  test("a dialog that opens meanwhile closes it", async () => {
    const ui = await open({ services: withHistory(["select 1"]) })
    await command(ui, "history")
    ui.app.run(async () => {
      await confirm(ui.app, { title: "Quit", message: "Sure?" })
    })
    await press(ui, "n")
    assert.equal(ui.app.state.history.picker, null)
    assert.equal(ui.app.state.searching, null)
  })

  test("closes when the connection changes: it is the one of the profile that is left", async () => {
    for (const focus of ["schema", "profiles"] as const) {
      const services = withHistory(["select 1"])
      const ui = await open({ services })
      ui.update((state) => focusPanel(state, "profiles"))
      services.connections.pause()
      ui.press("j", "enter")
      await new Promise<void>((resolve) => setImmediate(resolve))
      ui.update((state) => focusPanel(state, focus))
      ui.press(":")
      ui.terminal.type("history")
      ui.press("enter")
      await new Promise<void>((resolve) => setImmediate(resolve))
      assert.equal(ui.app.state.history.picker?.profile, "shop-local")
      services.connections.resume()
      await ui.settle()
      assert.equal(ui.app.state.profile?.name, "shop-staging")
      assert.equal(ui.app.state.history.picker, null)
      assert.equal(ui.app.state.searching, null)
    }
  })

  test("keeps the keys when the rows behind it are replaced", async () => {
    const services = withHistory(["select 1"])
    const ui = await open({ services })
    await openSample(ui.app)
    await ui.settle()
    ui.update((state) => {
      openObject(state, { kind: "query", title: "test" }, "select id from orders")
      focusPanel(state, "results")
    })
    services.connections.current?.pause()
    ui.press(":", "r", "u", "n", "enter")
    await new Promise<void>((resolve) => setImmediate(resolve))
    ui.press(":")
    ui.terminal.type("history")
    ui.press("enter")
    await new Promise<void>((resolve) => setImmediate(resolve))
    ui.terminal.settle()
    services.connections.current?.resume()
    await ui.settle()
    assert.notEqual(ui.app.state.history.picker, null)
    ui.terminal.type("1")
    assert.equal(ui.app.state.history.picker?.pattern, "1")
  })

  for (const theme of themeNames) {
    test(`in the ${theme} theme, no text has the colour of its background`, async () => {
      const services = withHistory(["select 1", "select 2"])
      const ui = openUiTest({ services, theme })
      await ui.settle()
      await press(ui, "enter")
      await runAll(ui, "select * from ordrs")
      await command(ui, "history")
      ui.terminal.type("sel")
      const lines = ui.terminal.screen()
      const top = lines.findIndex((line) => line.includes("History of"))
      for (let y = top; y < lines.length - 2; y++) {
        for (let x = 1; x < 79; x++) {
          const cell = ui.terminal.cell(x, y)
          assert.ok(cell.fg !== cell.bg || cell.fg === "default", JSON.stringify(cell))
        }
      }
      assert.ok(themes[theme])
    })
  }
})

describe("Enter", () => {
  test("puts the statement in a scratch text of the SQL panel, ready to run", async () => {
    const services = withHistory(["select id\nfrom orders", "select 2"])
    const ui = await open({ services })
    await command(ui, "history")
    ui.terminal.type("orders")
    await press(ui, "enter")
    assert.equal(text(ui), "select id\nfrom orders")
    assert.deepEqual(ui.app.state.open, { kind: "query", title: "scratch" })
    assert.equal(ui.app.state.focus, "sql")
    assert.equal(ui.app.state.mode, "normal")
    assert.deepEqual(sent(ui), [])
    await press(ui, "enter")
    assert.deepEqual(sent(ui), ["select id\nfrom orders"])
  })

  test("leaves what was typed in its own buffer", async () => {
    const ui = await open({ services: withHistory(["select 1"]) })
    ui.update((state) => focusPanel(state, "sql"))
    ui.press("i")
    ui.terminal.type("mine")
    ui.press("escape")
    await command(ui, "history")
    await press(ui, "enter")
    assert.equal(text(ui), "select 1")
    ui.press("ctrl+o")
    assert.equal(text(ui), "mine")
  })
})

describe("copying, deleting and clearing", () => {
  const prose = (ui: UiTest) => ui.screen().replace(/[│╭╮╰╯─\s]+/g, " ")

  /** The history of a profile, open on its newest statement. */
  async function openHistory(sqls: readonly string[], options: Options = {}): Promise<UiTest> {
    const ui = await open({ services: withHistory(sqls), ...options })
    await command(ui, "history")
    return ui
  }

  test("Ctrl+y copies the statement as it was written, and stays there", async () => {
    const ui = await openHistory(["select id\n  from orders", "select 2"])
    ui.press("down")
    await press(ui, "ctrl+y")
    assert.equal(ui.services.clipboard.text, "select id\n  from orders")
    assert.deepEqual(messages(ui), ["Copied the statement."])
    assert.equal(ui.app.state.history.picker?.list.cursor, 1)
    ui.services.clipboard.failNext(new Error("There is no xclip."))
    await press(ui, "ctrl+y")
    assert.equal(
      messages(ui)[0],
      "The statement was not copied. The system clipboard failed: There is no xclip.",
    )
  })

  test("Ctrl+x deletes every run of the statement, and goes to the one below", async () => {
    const ui = await openHistory(["select 1", "select 2", "select  1", "select 3"])
    ui.terminal.type("sel")
    ui.press("down")
    await press(ui, "ctrl+x")
    assert.deepEqual(shown(ui), ["select 3", "select 2"])
    assert.deepEqual(statements(saved(ui.services)), ["select 2", "select 3"])
    const { picker } = ui.app.state.history
    assert.equal(picker?.pattern, "sel")
    assert.equal(picker.list.cursor, 1)
    assert.deepEqual(messages(ui), ["The statement is deleted from the history of shop-local."])
    // The last row, then the only one.
    await press(ui, "ctrl+x")
    assert.equal(picker.list.cursor, 0)
    await press(ui, "ctrl+x")
    assert.deepEqual(saved(ui.services), [])
    assert.equal(ui.app.state.history.picker, null)
    assert.equal(ui.app.state.searching, null)
  })

  test("Ctrl+x keeps what was run since the list was read", async () => {
    const ui = await openHistory(["select 1", "select 2"])
    const path = historyPath(ui.services, local)
    const other = { at: 1, durationMs: 1, outcome: "done", detail: "", sql: "select 3" } as const
    await ui.services.files.appendText(path, writeEntry(other))
    await press(ui, "ctrl+x")
    assert.deepEqual(statements(saved(ui.services)), ["select 1", "select 3"])
  })

  test("nothing happens on nothing", async () => {
    const ui = await openHistory(["select 1"])
    ui.terminal.type("nope")
    await press(ui, "ctrl+y")
    await press(ui, "ctrl+x")
    assert.equal(ui.services.clipboard.text, "")
    assert.equal(saved(ui.services).length, 1)
    assert.deepEqual(messages(ui), [])
  })

  test("Ctrl+l asks, then clears the history of this profile only", async () => {
    const services = withHistory(["select 1", "select 2", "select 1"])
    const entry = { at: 1, durationMs: 1, outcome: "done", detail: "", sql: "select 9" } as const
    services.files.contents.set(historyPath(services, production), writeEntry(entry))
    const ui = await open({ services })
    await command(ui, "history")
    ui.terminal.type("2")
    await press(ui, "ctrl+l")
    assert.match(prose(ui), /Clear the history of shop-local/)
    assert.match(
      prose(ui),
      /Its 2 statements will be deleted from this computer, also those that the filter hides\./,
    )
    await press(ui, "y")
    assert.deepEqual(saved(services), [])
    assert.deepEqual(statements(saved(services, production)), ["select 9"])
    assert.equal(ui.app.state.history.picker, null)
    assert.deepEqual(messages(ui), ["The history of shop-local is cleared."])
    await command(ui, "history")
    assert.equal(messages(ui).at(-1), "No statement was run on shop-local yet.")
  })

  for (const key of ["n", "escape", "enter"]) {
    test(`${key} clears nothing, and shows the history as it was`, async () => {
      const ui = await openHistory(["select 1", "select 2", "select 3"])
      ui.terminal.type("sel")
      ui.press("down")
      const before = ui.screen()
      await press(ui, "ctrl+l", key)
      assert.equal(ui.screen(), before)
      assert.equal(saved(ui.services).length, 3)
      ui.terminal.type("ect 1")
      assert.deepEqual(shown(ui), ["select 1"])
    })
  }

  test("a file that cannot be written says so, and the statements stay", async () => {
    const ui = await openHistory(["select 1", "select 2"])
    ui.services.files.failNext(new Error("The disk is read-only."))
    await press(ui, "ctrl+x")
    assert.equal(messages(ui)[0], "The statement was not deleted. The disk is read-only.")
    assert.equal(shown(ui).length, 2)
    await press(ui, "ctrl+l")
    ui.services.files.failNext(new Error("The disk is read-only."))
    await press(ui, "y")
    assert.equal(messages(ui)[1], "The history was not cleared. The disk is read-only.")
    assert.equal(shown(ui).length, 2)
  })

  test("a read-only profile has them too: they are about files", async () => {
    const services = createFakeServices()
    const ui = await open({ services, profile: 2 })
    await runAll(ui, "select 1; select 2")
    await command(ui, "history")
    await press(ui, "ctrl+y")
    assert.equal(services.clipboard.text, "select 2")
    await press(ui, "ctrl+x")
    assert.deepEqual(statements(saved(services, production)), ["select 1"])
    await press(ui, "ctrl+l", "y")
    assert.deepEqual(saved(services, production), [])
  })

  for (const [columns, rows] of sizes) {
    test(`the question, at ${columns}x${rows}`, async (t) => {
      const ui = await openHistory(["select 1", "select 2"], { columns, rows })
      await press(ui, "ctrl+l")
      t.assert.snapshot(ui.screen(), asText)
    })
  }
})

test("ages and outcomes in words", () => {
  const minute = 60_000
  assert.deepEqual(
    [-5, 59_999, minute, 59 * minute, 60 * minute, 1439 * minute, 1440 * minute].map(writeAge),
    ["just now", "just now", "1 min ago", "59 min ago", "1 h ago", "23 h ago", "1 d ago"],
  )
  const entry = { at: 0, durationMs: 12, sql: "" }
  assert.deepEqual(
    [
      writeOutcome({ ...entry, outcome: "done", detail: "UPDATE 3" }),
      writeOutcome({ ...entry, outcome: "failed", detail: "a\nb" }),
      writeOutcome({ ...entry, outcome: "failed", detail: "" }),
      writeOutcome({ ...entry, outcome: "cancelled", detail: "" }),
    ],
    ["UPDATE 3 in 12 ms", "failed in 12 ms: a\\nb", "failed in 12 ms", "cancelled after 12 ms"],
  )
})

for (const [columns, rows] of sizes) {
  test(`a click leaves the history open, and the wheel moves in it, at ${columns}x${rows}`, async () => {
    const ui = await open({ columns, rows })
    await runAll(ui, Array.from({ length: 9 }, (_, index) => `select ${index + 1}`).join(";\n"))
    await command(ui, "history")
    ui.terminal.type("sel")
    const before = ui.screen()
    for (const [x, y] of [
      [2, 1],
      [Math.floor(columns / 2), Math.floor(rows / 2)],
      [columns - 2, rows - 4],
    ] as const) {
      ui.terminal.click(x, y)
    }
    assert.equal(ui.screen(), before)
    const { picker } = ui.app.state.history
    assert.equal(picker?.pattern, "sel")
    assert.equal(picker.list.cursor, 0)
    ui.terminal.wheel(Math.floor(columns / 2), Math.floor(rows / 2), "down")
    assert.equal(picker.list.cursor, 3)
  })
}
