import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { openUiTest, type UiTest } from "../../../test/helpers/ui.ts"
import { parseSnippet } from "../../config/snippets.ts"
import { createFakeServices } from "../../core/fakes/index.ts"
import type { Report, Scope, Snippet } from "../../core/index.ts"
import { focusPanel } from "../actions.ts"
import { bufferTitles } from "../buffers/titles.ts"
import { followDelayMs } from "./files.ts"

// Update the snapshots with: node --test --test-update-snapshots src/ui/queries/queries.test.ts
const asText = { serializers: [(value: string) => value] }

const snippet = (scope: Scope, name: string, text = `select '${name}';\n`): Snippet =>
  parseSnippet({ scope, name }, text)

const report = (scope: Scope, name: string, uses: readonly string[] = []): Report => ({
  scope,
  name,
  title: name,
  refreshSeconds: null,
  params: [],
  blocks: uses.map((used) => ({
    title: used,
    source: { kind: "snippet", name: used },
    chart: { type: "table", x: null, y: [], series: null, decimals: null },
    row: 1,
    width: 1,
  })),
})

const header = `-- @title Revenue
-- Kept as it is.
-- @param since date = 2026-01-01
`

/** Folders in both scopes, a name that both have, and a report of each. */
const files = [
  snippet("repo", "sales/2026/may"),
  snippet("repo", "sales/revenue", `${header}select 1;\nselect 2;\n`),
  snippet("repo", "pending"),
  snippet("user", "pending", "select 'mine';\n"),
  snippet("user", "tries/one"),
]
const reports = [report("repo", "dashboard", ["sales/revenue"]), report("user", "own")]

/** The app on these files, with the focus on the Queries panel. */
async function openPanel(columns = 80, rows = 40, items: readonly Snippet[] = files) {
  const services = createFakeServices()
  services.config.snippets.items = items
  services.config.reports.items = reports
  const ui = openUiTest({ columns, rows, services })
  await ui.settle()
  ui.update((state) => focusPanel(state, "queries"))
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

/** Puts the cursor of the panel on a row, by what `/` finds. */
async function goTo(ui: UiTest, name: string): Promise<void> {
  ui.update((state) => focusPanel(state, "queries"))
  ui.press("/")
  ui.terminal.type(name)
  // Then forgets the search, whose keys would be those of the panel.
  ui.press("enter")
  ui.update((state) => {
    state.queries.list.search.pattern = ""
  })
  await ui.settle()
}

/** Lets the app look at the files, as it does from time to time. */
async function look(ui: UiTest): Promise<void> {
  ui.advance(followDelayMs)
  await new Promise<void>((resolve) => setImmediate(resolve))
  await ui.settle()
}

const rowsOf = (ui: UiTest) =>
  ui.app.state.queries.list.items.map(({ label, depth }) => "  ".repeat(depth) + label)
const saved = ({ services }: UiTest) =>
  services.config.snippets.items.map(({ scope, name, text }) => `${scope}/${name}: ${text}`)
const textOf = (ui: UiTest) => ui.app.state.editor.vim.buffer.text
const messages = (ui: UiTest) => ui.app.state.notifications.map(({ message }) => message)
const titles = (ui: UiTest) => bufferTitles(ui.app.state)
const prose = (ui: UiTest) => ui.screen().replace(/[│╭╮╰╯─\s]+/g, " ")

/** Another program writes a file. */
function writeFile({ services }: UiTest, changed: Snippet): void {
  const { snippets } = services.config
  snippets.items = snippets.items.map((item) =>
    item.scope === changed.scope && item.name === changed.name ? changed : item,
  )
}

describe("the tree", () => {
  for (const [columns, rows] of [
    [80, 24],
    [160, 50],
  ] as const) {
    test(`at ${columns}x${rows}`, async (t) => {
      const ui = await openPanel(columns, rows)
      ui.press("G", "g", "g")
      t.assert.snapshot(ui.screen(), asText)
      await goTo(ui, "pending")
      t.assert.snapshot(ui.screen(), asText)
    })
  }

  test("has the folders, the snippets and the reports of each scope", async () => {
    const ui = await openPanel()
    assert.deepEqual(rowsOf(ui), [
      "repo  …/shop/.postuisql",
      "sales",
      "  2026",
      "    may",
      "  revenue",
      "pending",
      "dashboard",
      "user  ~/.postuisql",
      "tries",
      "  one",
      "own",
    ])
  })

  test("a name in both scopes shows the one of the repository, with a note", async () => {
    const ui = await openPanel()
    assert.match(ui.screen(), /◇ pending +\+yours/)
    assert.equal(ui.screen().match(/pending/g)?.length, 1)
    await goTo(ui, "pending")
    assert.match(ui.screen(), /─ hides your snippet ─╯/)
    await press(ui, "enter")
    assert.equal(textOf(ui), "select 'pending';\n")
  })

  test("says when there is nothing, and when the files cannot be read", async () => {
    const services = createFakeServices()
    services.config.snippets.items = []
    services.config.reports.items = []
    const empty = openUiTest({ services })
    await empty.settle()
    assert.match(empty.screen(), /No queries yet/)
    const failing = createFakeServices()
    failing.config.reports.failNext(new Error("The disk is gone."))
    const ui = openUiTest({ services: failing })
    await ui.settle()
    assert.match(ui.screen(), /Could not be read/)
    assert.deepEqual(messages(ui), ["The disk is gone."])
  })

  test("a file that cannot be read is told once, a wrong line when it is opened", async () => {
    const services = createFakeServices()
    const { repo } = services.config.directories
    services.config.snippets.items = files
    services.config.snippets.problems = [
      { file: `${repo}/queries/pending.sql`, line: 1, key: "@x", message: "A wrong line." },
      { file: `${repo}/queries/odd.sql`, line: null, key: null, message: "Not UTF-8." },
    ]
    const ui = openUiTest({ services })
    await ui.settle()
    assert.deepEqual(messages(ui), ["Not UTF-8."])
    await goTo(ui, "pending")
    await press(ui, "enter")
    assert.deepEqual(messages(ui), ["Not UTF-8.", "A wrong line."])
  })
})

describe("opening", () => {
  test("Enter opens a snippet in a buffer, once", async () => {
    const ui = await openPanel()
    await goTo(ui, "revenue")
    await press(ui, "enter")
    assert.equal(ui.app.state.focus, "sql")
    assert.match(textOf(ui), /^-- @title Revenue/)
    await goTo(ui, "may")
    await press(ui, "enter")
    await goTo(ui, "revenue")
    await press(ui, "enter")
    assert.deepEqual(titles(ui), ["sales/revenue", "sales/2026/may"])
  })

  test("Enter folds a folder, and opens a report", async () => {
    const ui = await openPanel()
    await press(ui, "g", "g", "enter")
    assert.doesNotMatch(ui.screen(), /revenue/)
    await goTo(ui, "own")
    await press(ui, "enter")
    assert.equal(ui.app.state.report.opened?.name, "own")
  })

  test("a snippet that is gone says so", async () => {
    const ui = await openPanel()
    await goTo(ui, "may")
    ui.services.config.snippets.items = []
    await press(ui, "enter")
    assert.deepEqual(messages(ui), ["The file sales/2026/may.sql is gone or cannot be read."])
  })
})

describe("creating, renaming and deleting", () => {
  test("n creates a snippet in the folder of the cursor, and opens it", async () => {
    const ui = await openPanel()
    await goTo(ui, "revenue")
    await press(ui, "n")
    ui.terminal.type("costs")
    await press(ui, "enter")
    assert.ok(saved(ui).includes("repo/sales/costs: "))
    assert.deepEqual(titles(ui), ["sales/costs"])
    assert.equal(ui.app.state.focus, "sql")
  })

  test("n refuses a name that is taken, and comes back after a failure", async () => {
    const ui = await openPanel()
    await goTo(ui, "pending")
    await press(ui, "n")
    ui.terminal.type("pending")
    await press(ui, "enter")
    assert.match(ui.screen(), /already used there/)
    ui.terminal.type("s")
    ui.services.config.snippets.failNext(new Error("The disk is full."))
    await press(ui, "enter")
    assert.match(prose(ui), /The snippet was not created\. The disk is full\./)
    await press(ui, "enter")
    assert.ok(saved(ui).includes("repo/pendings: "))
  })

  test("r comes back with the reason when the file cannot be renamed", async () => {
    const ui = await openPanel()
    await goTo(ui, "may")
    await press(ui, "r")
    ui.terminal.type("s")
    ui.services.config.snippets.failNext(new Error("The disk is full."))
    await press(ui, "enter")
    assert.match(prose(ui), /The snippet was not renamed\. The disk is full\./)
    await press(ui, "escape")
    assert.ok(rowsOf(ui).includes("    may"))
  })

  test("dd asks, deletes the file, and keeps the text in a scratch query", async () => {
    const ui = await openPanel()
    await goTo(ui, "revenue")
    await press(ui, "enter")
    await goTo(ui, "revenue")
    await press(ui, "d", "d")
    assert.match(prose(ui), /It is used by dashboard\. Its text stays open as a scratch query\./)
    // Enter says no.
    await press(ui, "enter")
    assert.ok(rowsOf(ui).includes("  revenue"))
    await press(ui, "d", "d", "y")
    assert.ok(!rowsOf(ui).includes("  revenue"))
    assert.deepEqual(titles(ui), ["scratch"])
    assert.match(textOf(ui), /select 2;/)
    assert.ok(!saved(ui).some((text) => text.startsWith("repo/sales/revenue")))
  })

  test("dd on a name of both scopes gives the one of the user back", async () => {
    const ui = await openPanel()
    await goTo(ui, "pending")
    await press(ui, "d", "d", "y")
    assert.deepEqual(rowsOf(ui).slice(-4), ["tries", "  one", "pending", "own"])
  })

  test("a report is renamed and deleted too, unless it is open", async () => {
    const ui = await openPanel()
    await goTo(ui, "own")
    await press(ui, "r")
    ui.terminal.type("ed")
    await press(ui, "enter")
    assert.ok(rowsOf(ui).includes("owned"))
    await press(ui, "enter")
    await goTo(ui, "owned")
    await press(ui, "d", "d")
    assert.match(messages(ui).at(-1) ?? "", /Close the report first/)
    await command(ui, "new")
    await goTo(ui, "owned")
    await press(ui, "d", "d", "y")
    assert.ok(!rowsOf(ui).includes("owned"))
  })

  test("a folder is not renamed nor deleted", async () => {
    const ui = await openPanel()
    await press(ui, "g", "g", "r")
    await press(ui, "d", "d")
    assert.deepEqual(ui.app.state.dialogs, [])
    assert.match(messages(ui)[0] ?? "", /A folder is only the path of its snippets/)
  })

  test("R shows the new report in the tree", async () => {
    const ui = await openPanel()
    await press(ui, "R")
    ui.terminal.type("costs")
    await press(ui, "enter")
    assert.ok(rowsOf(ui).includes("costs"))
  })
})

describe("a file that another program changes", () => {
  async function openRevenue(): Promise<UiTest> {
    const ui = await openPanel()
    await goTo(ui, "revenue")
    await press(ui, "enter")
    return ui
  }
  const changed = snippet("repo", "sales/revenue", "select 3;\n")

  test("is read again in a buffer without changes, and u brings the text back", async () => {
    const ui = await openRevenue()
    writeFile(ui, changed)
    await look(ui)
    assert.equal(textOf(ui), "select 3;\n")
    assert.deepEqual(titles(ui), ["sales/revenue"])
    assert.match(messages(ui)[0] ?? "", /revenue\.sql changed on the disk/)
    ui.press("u")
    assert.match(textOf(ui), /select 2;/)
  })

  test("is read again behind another buffer", async () => {
    const ui = await openRevenue()
    await command(ui, "new")
    writeFile(ui, changed)
    await look(ui)
    ui.press("g", "t")
    assert.equal(textOf(ui), "select 3;\n")
  })

  test("leaves what was typed", async () => {
    const ui = await openRevenue()
    ui.press("x")
    writeFile(ui, changed)
    await look(ui)
    assert.match(textOf(ui), /^- @title/)
  })

  test("waits for the end of the insertion", async () => {
    const ui = await openRevenue()
    ui.press("i")
    writeFile(ui, changed)
    await look(ui)
    assert.match(textOf(ui), /^-- @title/)
    ui.press("escape")
    await look(ui)
    assert.equal(textOf(ui), "select 3;\n")
  })

  test("appears in the tree while the panel has the focus", async () => {
    const ui = await openPanel()
    ui.services.config.snippets.items = [...files, snippet("repo", "added")]
    await look(ui)
    assert.ok(rowsOf(ui).includes("added"))
  })

  test("is not looked at once the interface is closed", async () => {
    const ui = await openPanel()
    ui.app.detach()
    ui.services.config.snippets.items = []
    await look(ui)
    assert.ok(rowsOf(ui).includes("pending"))
  })
})
