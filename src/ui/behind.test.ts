// What a connection does while another one is on the screen, and what is said of it there.
import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { openTwoConnections, type TwoConnections } from "../../test/helpers/two-connections.ts"
import type { UiTest } from "../../test/helpers/ui.ts"
import { parseSnippet } from "../config/snippets.ts"
import { computedField, type FakeConnection, inventedDialect } from "../core/fakes/index.ts"
import { ConnectionError, type Report } from "../core/index.ts"
import { defaultEngine } from "../engines/index.ts"
import { focusPanel, notify, openObject } from "./actions.ts"
import { confirm } from "./components/dialog.ts"
import { goToId } from "./components/list.ts"
import { countDelayMs } from "./grid/rows.ts"
import { lastSessionPath } from "./last-session.ts"
import type { App } from "./panel.ts"
import { followDelayMs, loadQueries } from "./queries/files.ts"
import { idOf } from "./queries/tree.ts"
import { openReport } from "./report/report.ts"

const sizes = [
  [80, 24],
  [160, 50],
] as const

/** Presses keys one by one, each once the work of the one before has ended. */
async function press(ui: UiTest, ...keys: string[]): Promise<void> {
  for (const key of keys) {
    ui.press(key)
    await ui.settle()
  }
}

/** Lets what was started reach the fakes, as far as it can. */
async function turn(ui: UiTest): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve))
  ui.terminal.settle()
}

/** Runs a text in the SQL panel of the connection on the screen, in a scratch query of its own. */
async function run(ui: UiTest, app: App, sql: string): Promise<void> {
  openObject(app.state, { kind: "query", title: "scratch" }, sql)
  focusPanel(app.state, "sql")
  app.redraw()
  ui.terminal.settle()
  await press(ui, "enter")
}

/** Types a text in a scratch query, which no file has. */
function typeText(app: App, text: string): void {
  openObject(app.state, { kind: "query", title: "scratch" }, "")
  app.state.editor.vim.replaceText(text)
  app.redraw()
}

function connectionOf({ ui }: TwoConnections, index: number): FakeConnection {
  return ui.services.connections.opened[index] ?? assert.fail("It is not open.")
}

const messages = ({ state }: App) => state.notifications.map(({ message }) => message)
const logged = ({ state }: App, text: string) =>
  state.messages.log.messages.filter(({ message }) => message.includes(text)).length
const status = (ui: UiTest) => ui.terminal.screen().at(-2) ?? ""
const prose = (ui: UiTest) => ui.screen().replace(/[│╭╮╰╯─▀▄█\s]+/g, " ")

describe("a question behind", () => {
  const asks = "shop-prod asks a question. 2gs goes to it."

  for (const [columns, rows] of sizes) {
    test(`is told once, and no key on the screen answers it, at ${columns}x${rows}`, async () => {
      const { ui, first, second } = await openTwoConnections(columns, rows)
      await press(ui, "g", "s")
      assert.ok(first.isShown())
      const answers: boolean[] = []
      second.run(async () => {
        answers.push(await confirm(second, { title: "Overwrite?", message: "The file exists." }))
      })
      await turn(ui)
      assert.ok(ui.screen().includes(asks), ui.screen())
      assert.doesNotMatch(ui.screen(), /Overwrite/)
      await press(ui, "y", "escape")
      assert.deepEqual(answers, [])
      assert.equal(second.state.dialogs.length, 1)
      assert.equal(logged(first, asks), 1)
      ui.advance(60_000)
      await press(ui, "j", "k")
      assert.equal(logged(first, asks), 1)
      assert.deepEqual(messages(first), [])

      await press(ui, "2", "g", "s")
      assert.match(ui.screen(), /Overwrite/)
      await press(ui, "y")
      assert.deepEqual(answers, [true])
    })
  }

  test("is no longer told once it is on the screen, and the next one is", async () => {
    const { ui, first, second } = await openTwoConnections()
    await press(ui, "g", "s")
    for (const title of ["One?", "Two?"]) {
      second.run(async () => {
        await confirm(second, { title, message: "Sure?" })
      })
      await turn(ui)
      assert.deepEqual(messages(first), [asks])
      await press(ui, "g", "s")
      assert.ok(ui.screen().includes(title))
      assert.deepEqual(messages(second), [])
      await press(ui, "y", "g", "s")
    }
    assert.equal(logged(first, asks), 2)
  })
})

describe("a report behind", () => {
  const report: Report = {
    scope: "repo",
    name: "numbers",
    title: "Numbers",
    refreshSeconds: 60,
    params: [],
    blocks: [
      {
        title: "",
        source: { kind: "sql", sql: "select 7" },
        chart: { type: "value", x: null, y: ["n"], series: null, decimals: null },
        row: 1,
        width: 1,
      },
    ],
  }

  async function openBoth(): Promise<TwoConnections & { refreshes: () => number }> {
    const two = await openTwoConnections()
    const { ui, second } = two
    ui.services.config.reports.items = [report]
    ui.services.shop.respond("select 7", { fields: [computedField("n", 23)], rows: [["7"]] })
    second.run(() => openReport(second, { scope: "repo", name: "numbers" }))
    await ui.settle()
    const { statements } = connectionOf(two, 1)
    const refreshes = () => statements.filter((sql) => sql.includes("select 7")).length
    assert.equal(refreshes(), 1)
    return { ...two, refreshes }
  }

  test("makes no call when its time comes, and refreshes when it is shown", async () => {
    const two = await openBoth()
    const { ui, refreshes } = two
    const { statements } = connectionOf(two, 1)
    await press(ui, "g", "s")
    const before = statements.length
    for (let minute = 0; minute < 3; minute++) {
      ui.advance(60_000)
      await ui.settle()
    }
    assert.equal(statements.length, before)
    await press(ui, "g", "s")
    assert.equal(refreshes(), 2)
    // Then it goes on as before.
    ui.advance(60_000)
    await ui.settle()
    assert.equal(refreshes(), 3)
  })

  test("sends nothing when it is shown before its time", async () => {
    const { ui, refreshes } = await openBoth()
    ui.advance(20_000)
    await press(ui, "g", "s")
    ui.advance(20_000)
    await press(ui, "g", "s")
    assert.equal(refreshes(), 1)
    ui.advance(20_000)
    await ui.settle()
    assert.equal(refreshes(), 2)
  })

  test("is forgotten when it is closed, and when the connection is", async () => {
    const { ui, first, second, refreshes } = await openBoth()
    await press(ui, "g", "s")
    ui.advance(60_000)
    first.workspaces.close(second.id)
    ui.advance(60_000)
    await ui.settle()
    assert.equal(refreshes(), 1)
  })
})

describe("a transaction that is left open", () => {
  const told =
    "shop-prod still has a transaction open. Run COMMIT or ROLLBACK there, since others can wait for it."

  for (const [columns, rows] of sizes) {
    test(`is told once for each transaction, at ${columns}x${rows}`, async () => {
      const { ui, first, second } = await openTwoConnections(columns, rows)
      await run(ui, second, "begin")
      await press(ui, "g", "s")
      assert.ok(prose(ui).includes(told), ui.screen())
      for (const _ of [1, 2]) {
        await press(ui, "g", "s", "g", "s")
      }
      assert.ok(first.isShown())
      assert.equal(logged(first, told), 1)

      await press(ui, "g", "s")
      await run(ui, second, "commit")
      await press(ui, "g", "s")
      assert.equal(logged(first, told), 1)
      await press(ui, "g", "s")
      await run(ui, second, "begin")
      ui.advance(60_000)
      await press(ui, "g", "s")
      assert.equal(logged(first, told), 2)
    })
  }

  test("is another one when a single run ends it and begins the next", async () => {
    const { ui, first, second } = await openTwoConnections()
    await run(ui, second, "begin")
    await press(ui, "g", "s", "g", "s")
    openObject(second.state, { kind: "query", title: "scratch" }, "commit;\nbegin;")
    focusPanel(second.state, "sql")
    await press(ui, "V", "j", "enter")
    assert.equal(second.state.session.connection?.transactionState, "in-transaction")
    ui.advance(60_000)
    await press(ui, "escape", "g", "s")
    assert.equal(logged(first, told), 2)
  })

  test("is told in the words of its dialect", async () => {
    const two = await openTwoConnections()
    const { ui } = two
    const { dialect } = defaultEngine()
    const { transaction } = dialect
    connectionOf(two, 1).transactionState = "in-transaction"
    Reflect.set(dialect, "transaction", inventedDialect.transaction)
    try {
      await press(ui, "g", "s")
      assert.match(prose(ui), /Run KEEP or DROP IT there/)
    } finally {
      Reflect.set(dialect, "transaction", transaction)
    }
  })

  test("is not told for work that has its own, nor when its connection closes", async () => {
    const two = await openTwoConnections()
    const { ui, first, second } = two
    connectionOf(two, 1).transactionState = "in-transaction"
    second.state.busy = [{ id: 1, label: "Importing", since: 0, cancel: null, cancelling: false }]
    await press(ui, "g", "s")
    assert.equal(logged(first, told), 0)
    await press(ui, "g", "s")
    second.state.busy = []
    first.workspaces.close(second.id)
    assert.ok(first.isShown())
    assert.equal(logged(first, told), 0)
  })
})

describe("quitting with several connections", () => {
  /** A text in the first, a snippet and two changes in the second, a transaction in both. */
  async function openLosing(columns = 80, rows = 24): Promise<TwoConnections> {
    const two = await openTwoConnections(columns, rows)
    const { ui, first, second } = two
    ui.services.config.snippets.items = [
      parseSnippet({ scope: "repo", name: "pending" }, "select 1;\n"),
    ]
    await run(ui, second, "begin")
    openObject(second.state, { kind: "snippet", scope: "repo", name: "pending" }, "select 1;\n")
    second.state.editor.vim.replaceText("select 2;\n")
    for (const _ of [1, 2]) {
      second.state.queue.insert({ schema: "public", name: "orders" })
    }
    await press(ui, "g", "s")
    await run(ui, first, "begin")
    typeText(first, "select 3")
    focusPanel(first.state, "results")
    return two
  }

  /** What each connection would still lose. */
  const left = (two: TwoConnections) =>
    [two.first, two.second].map(({ state }, index) => [
      state.queue.changes.length,
      state.editor.vim.buffer.text.trim(),
      connectionOf(two, index).transactionState,
    ])
  const all = [
    [0, "select 3", "in-transaction"],
    [2, "select 2;", "in-transaction"],
  ]
  const fileOf = ({ ui }: TwoConnections) => ui.services.config.snippets.items[0]?.text

  for (const [columns, rows] of sizes) {
    test(`is one question, with what each one would lose, at ${columns}x${rows}`, async () => {
      const two = await openLosing(columns, rows)
      const { ui, first, second } = two
      await press(ui, "q")
      assert.equal(first.state.dialogs.length + second.state.dialogs.length, 1)
      assert.ok(first.isShown())
      const text = prose(ui)
      for (const line of [
        "shop-local: 1 unsaved text (scratch 2), an open transaction.",
        "shop-prod: 1 unsaved snippet (pending), 2 queued changes, an open transaction.",
        "Keep a text with :saveas <name>.",
        "Quitting rolls back what is not committed.",
        "Save the snippet, then review the changes",
        "Quit without saving",
      ]) {
        assert.ok(text.includes(line), `${line}\n${ui.screen()}`)
      }

      await press(ui, "escape")
      assert.equal(ui.stops(), 0)
      assert.ok(first.isShown())
      assert.deepEqual(left(two), all)
      assert.equal(fileOf(two), "select 1;\n")
    })
  }

  test("rolls back every transaction once the user agrees", async () => {
    const two = await openLosing()
    const { ui } = two
    await press(ui, "q", "k", "enter")
    assert.equal(ui.stops(), 1)
    for (const index of [0, 1]) {
      assert.equal(connectionOf(two, index).statements.at(-1), "ROLLBACK")
    }
    assert.deepEqual(
      left(two).map(([changes]) => changes),
      [0, 0],
    )
    assert.equal(fileOf(two), "select 1;\n")
  })

  test("saves the snippets of a connection behind, then shows its changes", async () => {
    const two = await openLosing()
    const { ui, second } = two
    connectionOf(two, 1).transactionState = "idle"
    await press(ui, "q", "g", "g", "enter")
    assert.equal(fileOf(two), "select 2;\n")
    assert.equal(ui.stops(), 0)
    assert.ok(second.isShown())
    assert.ok(second.state.review !== null)
    assert.equal(connectionOf(two, 0).transactionState, "in-transaction")
  })

  test("asks about a file that changed over its connection, then quits from where the user was", async () => {
    const two = await openLosing()
    const { ui, first, second } = two
    second.state.queue.discardAll()
    ui.services.config.snippets.items = [
      parseSnippet({ scope: "repo", name: "pending" }, "select 'theirs';\n"),
    ]
    await press(ui, "q", "g", "g", "enter")
    assert.ok(second.isShown())
    assert.match(prose(ui), /pending\.sql changed/)
    // To do nothing there stays, and loses nothing anywhere.
    await press(ui, "escape")
    assert.equal(ui.stops(), 0)
    assert.equal(connectionOf(two, 0).transactionState, "in-transaction")
    focusPanel(second.state, "results")
    await press(ui, "g", "s", "q", "g", "g", "enter", "g", "g", "enter")
    assert.equal(fileOf(two), "select 2;\n")
    assert.equal(ui.stops(), 1)
    assert.ok(first.isShown())
    ui.app.detach()
    await ui.app.idle()
    const session = ui.services.files.contents.get(lastSessionPath(ui.services)) ?? ""
    assert.match(session, /"name":"shop-local"/)
  })

  test("says with its own name that a file behind could not be written", async () => {
    const two = await openLosing()
    const { ui, second } = two
    ui.services.config.snippets.failNext(new Error("The disk is full."))
    await press(ui, "q", "g", "g", "enter")
    assert.ok(second.isShown())
    assert.match(status(ui), /The disk is full\./)
    assert.equal(ui.stops(), 0)
    assert.deepEqual(left(two), all)
  })

  test("fits with nine connections", async () => {
    const { ui, first } = await openTwoConnections()
    for (let count = 2; count < 9; count++) {
      first.workspaces.open()
    }
    first.everyWorkspace((app) => {
      typeText(app, "select 1")
      app.state.queue.insert({ schema: "public", name: "orders" })
    })
    first.quit()
    await ui.settle()
    const lines = ui.terminal.screen().filter((line) => /: 1 unsaved text, 1 queued/.test(line))
    assert.equal(lines.length, 9, ui.screen())
    assert.match(prose(ui), /Keep a text with :saveas/)
    assert.match(prose(ui), /Quit without saving/)
  })
})

describe("a snippet that is open in two connections", () => {
  async function openSnippets(): Promise<TwoConnections> {
    const two = await openTwoConnections()
    const { ui, first, second } = two
    ui.services.config.snippets.items = [
      parseSnippet({ scope: "repo", name: "pending" }, "select 1;\n"),
    ]
    for (const app of [first, second]) {
      openObject(app.state, { kind: "snippet", scope: "repo", name: "pending" }, "select 1;\n")
    }
    focusPanel(second.state, "queries")
    second.run(() => loadQueries(second, idOf("snippet", "repo", "pending")))
    await ui.settle()
    return two
  }

  const opened = ({ first, second }: TwoConnections) =>
    [first, second].map(({ state }) => {
      const { open } = state
      return open?.kind === "snippet" ? open.name : open?.kind === "query" ? open.title : null
    })

  test("has its new name in both when it is renamed", async () => {
    const two = await openSnippets()
    const { ui, first } = two
    await press(ui, "r", "ctrl+u")
    ui.terminal.type("renamed")
    await press(ui, "enter")
    assert.deepEqual(opened(two), ["renamed", "renamed"])
    await press(ui, "g", "s")
    assert.ok(first.isShown())
    assert.match(ui.screen(), /5 SQL.* renamed /)
    ui.app.detach()
  })

  test("becomes a scratch query in both when it is deleted, with what was typed behind", async () => {
    const two = await openSnippets()
    const { ui, first } = two
    first.state.editor.vim.replaceText("select 'mine'")
    await press(ui, "d", "d")
    assert.match(prose(ui), /Its text stays open as a .*scratch query, with what you typed\./)
    await press(ui, "y")
    assert.deepEqual(opened(two), ["scratch", "scratch"])
    assert.equal(first.state.editor.vim.buffer.text, "select 'mine'")
    ui.app.detach()
  })

  test("is read again in both when its file changes, except where the user typed", async () => {
    const two = await openSnippets()
    const { ui, first, second } = two
    const change = async (text: string) => {
      ui.services.config.snippets.items = [parseSnippet({ scope: "repo", name: "pending" }, text)]
      ui.advance(followDelayMs)
      await turn(ui)
    }
    const texts = () => [first, second].map(({ state }) => state.editor.vim.buffer.text.trim())
    await change("select 2;\n")
    assert.deepEqual(texts(), ["select 2;", "select 2;"])
    first.state.editor.vim.replaceText("select 'mine'")
    await change("select 3;\n")
    assert.deepEqual(texts(), ["select 'mine'", "select 3;"])
    ui.app.detach()
  })

  test("a report that is open behind is neither renamed nor deleted", async () => {
    const two = await openTwoConnections()
    const { ui, first, second } = two
    const report = ui.services.config.reports.items[0] ?? assert.fail("There is no report.")
    const { scope, name } = report
    first.run(() => openReport(first, { scope, name }))
    await ui.settle()
    focusPanel(second.state, "queries")
    goToId(second.state.queries.list, idOf("report", scope, name))
    for (const keys of [["r"], ["d", "d"]]) {
      await press(ui, ...keys)
      assert.equal(second.state.dialogs.length, 0)
      assert.equal(
        messages(second).at(-1),
        `${name} is open on shop-local. Close the report there first.`,
      )
      second.state.notifications = []
    }
    ui.app.detach()
  })
})

describe("a macro", () => {
  /** A text in the second connection, and a macro in `"a` that goes on over it until it is stopped. */
  async function openEndless(): Promise<TwoConnections> {
    const two = await openTwoConnections()
    const { ui, second } = two
    openObject(second.state, { kind: "query", title: "scratch" }, "ab")
    focusPanel(second.state, "sql")
    second.state.editor.vim.register.record("a", "ix\x1bu@a")
    second.redraw()
    ui.terminal.settle()
    return two
  }

  test("that is played stops when its connection goes behind, and one undo takes it back", async () => {
    const { ui, first, second } = await openEndless()
    const { vim } = second.state.editor
    ui.press("@", "a")
    await turn(ui)
    // No key goes to another connection meanwhile.
    ui.press("g", "s")
    assert.ok(second.isShown())
    assert.equal(vim.playing, "a")

    // One that opens, or that is saved before quitting, can come on the screen without a key.
    first.workspaces.show(first.id)
    assert.equal(vim.playing, undefined)
    const { text } = vim.buffer
    await ui.settle()
    assert.equal(vim.buffer.text, text)
    assert.deepEqual(second.state.busy, [])
    assert.equal(second.state.mode, "normal")
    assert.deepEqual(messages(first), [])
    ui.press("ctrl+c")
    assert.match(messages(first).at(-1) ?? "", /^Nothing is running\. /)

    await press(ui, "g", "s")
    assert.ok(second.isShown())
    if (text !== "ab") {
      ui.press("u")
    }
    assert.equal(vim.buffer.text, "ab")
  })

  test("that is recorded goes on once its connection is shown again", async () => {
    const { ui, first, second } = await openEndless()
    await press(ui, "q", "b", "x", "g", "s")
    assert.ok(first.isShown())
    assert.doesNotMatch(ui.screen(), /recording/)
    // These are keys of the other connection.
    focusPanel(first.state, "results")
    await press(ui, "j", "k", "g", "s")
    assert.match(ui.screen(), /recording @b/)
    await press(ui, "u", "q")
    assert.equal(second.state.editor.vim.register.get("b")?.text, "xu")
    assert.equal(ui.stops(), 0)
  })

  test("leaves q to the quit question of the other panels, and :q to the editor", async () => {
    const { ui, first } = await openEndless()
    typeText(first, "select 1")
    await press(ui, "q", "escape")
    assert.equal(ui.stops(), 0)
    assert.ok(!/─ Quit ─/.test(ui.screen()))
    await press(ui, ":", "q", "enter")
    assert.match(ui.screen(), /─ Quit ─/)
    assert.match(prose(ui), /shop-local: 1 unsaved text/)
  })
})

describe("what runs behind", () => {
  const slow = "select 'slow'"

  test("is not cancelled by Ctrl+c, which says where it runs", async () => {
    const two = await openTwoConnections()
    const { ui, first, second } = two
    const connection = connectionOf(two, 1)
    connection.pause()
    openObject(second.state, { kind: "query", title: "scratch" }, slow)
    focusPanel(second.state, "sql")
    ui.press("enter")
    await turn(ui)
    ui.press("g", "s")
    await turn(ui)
    ui.press("ctrl+c")
    await turn(ui)
    assert.deepEqual(messages(first), [
      "Nothing is running here. Go to shop-prod to cancel what runs there. Press q to quit.",
    ])
    // In the editor, q records a macro.
    first.state.notifications = []
    focusPanel(first.state, "sql")
    ui.press("ctrl+c")
    assert.deepEqual(messages(first), [
      "Nothing is running here. Go to shop-prod to cancel what runs there. Type :q in normal mode to quit.",
    ])
    assert.ok(second.state.busy.every(({ cancelling }) => !cancelling))
    connection.resume()
    await ui.settle()
    assert.equal(second.state.run.failure, null)
    assert.equal(second.state.run.results.length, 1)
  })

  test("does not count its rows", async () => {
    const two = await openTwoConnections()
    const { ui, second } = two
    const connection = connectionOf(two, 1)
    connection.pause()
    openObject(second.state, { kind: "query", title: "scratch" }, "select * from public.orders")
    focusPanel(second.state, "sql")
    ui.press("enter")
    await turn(ui)
    ui.press("g", "s")
    connection.resume()
    await ui.settle()
    const before = connection.statements.length
    ui.advance(countDelayMs * 10)
    await ui.settle()
    assert.equal(connection.statements.length, before)
  })

  test("a connection that is lost behind is told there, and leaves the other as it was", async () => {
    const two = await openTwoConnections()
    const { ui, first, second } = two
    second.run(async () => {
      await Promise.reject(new ConnectionError("lost", "The server closed the connection."))
    })
    await press(ui, "g", "s")
    assert.deepEqual(messages(first), ["shop-prod: The server closed the connection."])
    notify(first.state, "Still here.")
    await run(ui, first, "select 1")
    assert.equal(first.state.run.failure, null)
  })
})
