import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { openUiTest, type UiTest } from "../../../test/helpers/ui.ts"
import { parseSnippetHeader } from "../../config/snippet-header.ts"
import {
  computedField,
  createFakeServices,
  type FakeServices,
  sampleSnippets,
} from "../../core/fakes/index.ts"
import { PgError, type Row, type Snippet } from "../../core/index.ts"
import { focusPanel, openObject, showTab } from "../actions.ts"
import { isModified } from "../editor/editor.ts"
import { openSnippet } from "../open-snippet.ts"
import { openReport } from "../report/report.ts"
import { maxChartRows } from "./current.ts"

// Update the snapshots with: node --test --test-update-snapshots src/ui/charts/chart-tab.test.ts
const asText = { serializers: [(value: string) => value] }

const sizes = [
  [80, 24],
  [160, 50],
] as const

const sales = "select month, city, revenue, cost from sales"
const salesFields = [
  computedField("month", 25),
  computedField("city", 25),
  computedField("revenue", 1700),
  computedField("cost", 1700),
]
const salesRows: readonly Row[] = [
  ["Jan", "Lyon", "100", "40"],
  ["Feb", "Lyon", "300", "90"],
  ["Mar", "Oslo", "200", "75"],
]

function snippetOf(text: string, name = "sales/monthly"): Snippet {
  const { title, description, params, chart } = parseSnippetHeader(text).metadata
  return { scope: "repo", name, text, title, description, params, chart }
}

const line = "-- @chart bar x=month y=revenue"
const monthly = snippetOf(`-- @title Monthly sales\n${line}\n${sales};\n`)

interface Options {
  readonly columns?: number
  readonly rows?: number
  readonly services?: FakeServices
}

/** The app connected to the first sample profile, with the sales. */
async function connect(options: Options = {}): Promise<UiTest> {
  const { columns = 80, rows = 24, services = createFakeServices() } = options
  services.shop.respond(sales, { fields: salesFields, rows: salesRows })
  services.config.snippets.items = [...sampleSnippets, monthly]
  const ui = openUiTest({ columns, rows, services })
  await ui.settle()
  ui.press("enter")
  await ui.settle()
  return ui
}

async function open(ui: UiTest, snippet: Snippet): Promise<void> {
  ui.update(() => openSnippet(ui.app, snippet))
  await ui.settle()
}

async function press(ui: UiTest, ...keys: string[]): Promise<void> {
  ui.press(...keys)
  await ui.settle()
}

const textOf = (ui: UiTest) => ui.app.state.editor.vim.buffer.text
const message = (ui: UiTest) => ui.app.state.notifications.at(-1)?.message ?? ""
/** The text of a file as the editor has it: without the line break at its end. */
const shown = (text: string) => text.replace(/\n$/, "")
const savedText = (ui: UiTest, name = monthly.name) =>
  ui.services.config.snippets.items.find((snippet) => snippet.name === name)?.text

/** What was drawn last, by the names of the series. */
const drawn = (ui: UiTest) => ui.app.state.chart.drawn?.data

for (const [columns, rows] of sizes) {
  describe(`at ${columns}x${rows}`, () => {
    test("opening a snippet with a chart draws it", async (t) => {
      const ui = await connect({ columns, rows })
      const sample = sampleSnippets.at(0)
      assert.ok(sample)
      await open(ui, sample)
      assert.equal(ui.app.state.focus, "results")
      ui.advance(10_000)
      ui.advance(10_000)
      t.assert.snapshot(ui.screen(), asText)
    })

    test("the form, and the query without a chart", async (t) => {
      const ui = await connect({ columns, rows })
      await open(ui, snippetOf(`${sales};\n`))
      assert.equal(ui.app.state.focus, "sql")
      ui.update((state) => {
        showTab(state, "chart")
        focusPanel(state, "results")
      })
      t.assert.snapshot(ui.screen(), asText)
      ui.update((state) => focusPanel(state, "sql"))
      await press(ui, "enter")
      ui.update((state) => focusPanel(state, "results"))
      await press(ui, "c")
      ui.advance(10_000)
      ui.advance(10_000)
      t.assert.snapshot(ui.screen(), asText)
    })
  })
}

describe("the form", () => {
  test("changes the type in the tab, in the text and in the file", async () => {
    const ui = await connect()
    await open(ui, monthly)
    assert.match(ui.screen(), /bar · 3 rows/)
    await press(ui, "c")
    // From bar to line: three types further.
    await press(ui, "l", "l", "l", "enter")
    const expected = monthly.text.replace("@chart bar", "@chart line")
    assert.match(ui.screen(), /line · 3 rows/)
    assert.equal(textOf(ui), shown(expected))
    assert.equal(savedText(ui), expected)
    assert.equal(isModified(ui.app.state.editor), false)
    assert.equal(message(ui), "Saved the chart in sales/monthly.sql.")
  })

  test("changes the columns and the series", async () => {
    const ui = await connect()
    await open(ui, monthly)
    await press(ui, "c", "tab", "l", "tab")
    ui.terminal.type(", cost")
    await press(ui, "tab", "l", "enter")
    assert.match(savedText(ui) ?? "", /^-- @chart bar x=city y=revenue,cost series=month$/m)
    assert.deepEqual(drawn(ui)?.categories, ["Lyon", "Oslo"])
    assert.equal(drawn(ui)?.series.length, 6)
  })

  test("refuses a y column that is not numeric, and one that is not there", async () => {
    const ui = await connect()
    await open(ui, monthly)
    await press(ui, "c", "tab", "tab", "ctrl+u")
    ui.terminal.type("city")
    await press(ui, "enter")
    assert.match(ui.screen(), /city does not hold numbers\./)
    ui.press("ctrl+u")
    ui.terminal.type("revenu")
    await press(ui, "enter")
    assert.match(ui.screen(), /There is no column revenu\./)
    ui.press("ctrl+u")
    ui.terminal.type("revenue cost")
    await press(ui, "enter")
    assert.match(ui.screen(), /Write a, b\./)
    ui.press("ctrl+u")
    await press(ui, "enter")
    assert.match(ui.screen(), /This type needs a y column\./)
    await press(ui, "escape")
    assert.equal(savedText(ui), monthly.text)
    assert.equal(textOf(ui), shown(monthly.text))
  })

  test("takes any column for a table, and no x where the type needs none", async () => {
    const ui = await connect()
    await open(ui, monthly)
    await press(ui, "c", "h", "tab", "h", "tab", "ctrl+u")
    ui.terminal.type("city")
    await press(ui, "enter")
    assert.match(savedText(ui) ?? "", /^-- @chart table y=city$/m)
    await press(ui, "c", "l", "enter")
    assert.match(ui.screen(), /This type needs an x column\./)
  })

  test("keeps the decimals, which it does not ask", async () => {
    const ui = await connect()
    const text = `-- @chart value y=revenue decimals=1\n${sales};\n`
    const total = snippetOf(text, "total")
    ui.services.config.snippets.items = [total]
    await open(ui, total)
    await press(ui, "c", "enter")
    assert.equal(savedText(ui, "total"), text)
    await press(ui, "c", "tab", "tab", "ctrl+u")
    ui.terminal.type("cost")
    await press(ui, "enter")
    assert.match(savedText(ui, "total") ?? "", /^-- @chart value y=cost decimals=1$/m)
  })

  test("saves only the chart when the statement has changes that are not saved", async () => {
    const ui = await connect()
    await open(ui, monthly)
    ui.update((state) => {
      focusPanel(state, "sql")
      state.editor.vim.replaceText(monthly.text.replace("cost", "cost, 1"))
      focusPanel(state, "results")
    })
    await press(ui, "c", "l", "enter")
    assert.equal(savedText(ui), monthly.text.replace("@chart bar", "@chart stacked-bar"))
    assert.match(textOf(ui), /@chart stacked-bar.*\n.*cost, 1/)
    assert.equal(isModified(ui.app.state.editor), true)
  })

  test("adds the line to a query that is in no file, and one undo removes it", async () => {
    const ui = await connect()
    ui.update((state) => {
      openObject(state, { kind: "query", title: "scratch" }, `select 1;\n${sales};`)
      focusPanel(state, "sql")
      state.editor.vim.moveTo({ line: 1, column: 7 })
    })
    await press(ui, "enter")
    ui.update((state) => {
      showTab(state, "chart")
      focusPanel(state, "results")
    })
    await press(ui, "c", "enter")
    assert.equal(textOf(ui), `${line}\nselect 1;\n${sales};`)
    assert.deepEqual(ui.app.state.editor.vim.buffer.cursor, { line: 2, column: 7 })
    assert.match(message(ui), /It is not saved in a file\.$/)
    assert.match(ui.screen(), /bar · 3 rows/)
    ui.update((state) => focusPanel(state, "sql"))
    await press(ui, "u")
    assert.equal(textOf(ui), `select 1;\n${sales};`)
  })

  test("needs a result", async () => {
    const ui = await connect()
    ui.update((state) => {
      openObject(state, { kind: "query", title: "scratch" }, sales)
      showTab(state, "chart")
      focusPanel(state, "results")
    })
    await press(ui, "c")
    assert.match(message(ui), /^Run a statement that returns rows first/)
    assert.deepEqual(ui.app.state.dialogs, [])
  })

  test("says when the file cannot be written, and keeps the chart in the text", async () => {
    const ui = await connect()
    await open(ui, monthly)
    ui.services.config.snippets.items = []
    await press(ui, "c", "l", "enter")
    assert.match(ui.app.state.notifications.at(0)?.message ?? "", /only in the SQL panel/)
    assert.match(textOf(ui), /@chart stacked-bar/)
    assert.equal(isModified(ui.app.state.editor), true)
  })
})

describe("the tab", () => {
  test("follows a statement that runs again", async () => {
    const ui = await connect()
    await open(ui, monthly)
    assert.deepEqual(drawn(ui)?.categories, ["Jan", "Feb", "Mar"])
    ui.services.shop.respond(sales, {
      fields: salesFields,
      rows: [...salesRows, ["Apr", "Oslo", "900", "10"]],
    })
    await press(ui, "R")
    assert.deepEqual(drawn(ui)?.categories, ["Jan", "Feb", "Mar", "Apr"])
    assert.match(ui.screen(), /bar · 4 rows/)
  })

  test("follows the line as it is typed, without reading the rows again", async () => {
    const ui = await connect()
    await open(ui, monthly)
    const { current } = ui.services.connections
    const count = current?.statements.length
    ui.update((state) => state.editor.vim.replaceText(monthly.text.replace("y=revenue", "y=cost")))
    assert.deepEqual(drawn(ui)?.series.at(0)?.values, [40, 90, 75])
    ui.update((state) =>
      state.editor.vim.replaceText(monthly.text.replace("@chart bar", "@chart pie")),
    )
    assert.match(ui.screen(), /Line 2: pie is not a chart type/)
    assert.equal(current?.statements.length, count)
  })

  test("names the columns when one is missing", async () => {
    const ui = await connect()
    await open(ui, snippetOf(monthly.text.replace("y=revenue", "y=profit")))
    assert.match(ui.screen(), /The result has no column named profit\./)
    assert.match(ui.screen(), /Columns of the result: month, city, revenue, cost/)
  })

  test("says that only the first rows are drawn", async () => {
    const services = createFakeServices()
    const ui = await connect({ services })
    const rows = Array.from({ length: maxChartRows + 1 }, (_, at): Row => [`${at}`, "", "1", "1"])
    services.shop.respond(sales, { fields: salesFields, rows })
    await open(ui, monthly)
    assert.match(ui.screen(), /bar · the first 5,000 rows/)
    assert.equal(drawn(ui)?.categories.length, maxChartRows)
  })

  test("says when the rows could not be read, until the next run", async () => {
    const ui = await connect()
    await open(ui, monthly)
    ui.update((state) => showTab(state, "results"))
    await press(ui, "R")
    const error = new PgError({ severity: "ERROR", code: "57014", message: "too slow" })
    ui.services.connections.current?.failNext(error)
    ui.update((state) => showTab(state, "chart"))
    await ui.settle()
    assert.match(ui.screen(), /too slow/)
    await press(ui, "R")
    assert.match(ui.screen(), /bar · 3 rows/)
  })

  test("can be cancelled while it reads the rows", async () => {
    const ui = await connect()
    await open(ui, monthly)
    ui.update((state) => showTab(state, "results"))
    await press(ui, "R")
    ui.services.connections.current?.pause()
    ui.update((state) => showTab(state, "chart"))
    await new Promise<void>((resolve) => setImmediate(resolve))
    ui.terminal.settle()
    // The chart of the run before stays meanwhile.
    assert.match(ui.screen(), /bar · 3 rows/)
    await press(ui, "ctrl+c")
    assert.match(ui.screen(), /Cancelled\. Run the statement again/)
    ui.services.connections.current?.resume()
  })

  test("frees the rows with the connection", async () => {
    const ui = await connect()
    await open(ui, monthly)
    assert.notEqual(ui.app.state.chart.loaded, null)
    ui.update((state) => focusPanel(state, "profiles"))
    await press(ui, "x")
    assert.equal(ui.app.state.chart.loaded, null)
    assert.match(ui.screen(), /Run the statement to draw its chart\./)
  })
})

describe("opening a snippet", () => {
  test("does not run what does more than read", async () => {
    const ui = await connect()
    const count = ui.services.connections.current?.statements.length
    for (const sql of ["delete from orders", `${sales}; drop table orders`]) {
      await open(ui, snippetOf(`${line}\n${sql};`))
      assert.equal(ui.app.state.focus, "sql")
      assert.match(message(ui), /does more than read, so it was not run\.$/)
    }
    assert.equal(ui.services.connections.current?.statements.length, count)
  })

  test("shows its rows in the Results tab too, and says nothing when it works", async () => {
    const ui = await connect()
    const before = ui.app.state.notifications.length
    await open(ui, monthly)
    assert.equal(ui.app.state.notifications.length, before)
    ui.update((state) => showTab(state, "results"))
    await ui.settle()
    assert.match(ui.screen(), /Mar .*Oslo .*200/)
  })

  test("closes the report that hides the SQL panel", async () => {
    const ui = await connect()
    const { reports } = ui.services.config
    const report = reports.items.at(0)
    assert.ok(report)
    ui.app.run(() => openReport(ui.app, report))
    await ui.settle()
    assert.notEqual(ui.app.state.report.opened, null)
    await open(ui, monthly)
    assert.equal(ui.app.state.report.opened, null)
    assert.match(ui.screen(), /bar · 3 rows/)
  })

  test("asks for its parameters, then draws the chart", async () => {
    const ui = await connect()
    const bound = `${sales} where city = $1`
    ui.services.shop.respond(bound, { fields: salesFields, rows: salesRows.slice(0, 2) })
    const text = `-- @param city text = Lyon\n${line}\n${sales} where city = :city;`
    await open(ui, snippetOf(text))
    assert.match(ui.screen(), /city \(text\)/)
    await press(ui, "enter")
    assert.match(ui.screen(), /bar · 2 rows/)
    assert.deepEqual(drawn(ui)?.categories, ["Jan", "Feb"])
  })

  test("leaves what was typed in its own buffer", async () => {
    const ui = await connect()
    ui.update((state) => state.editor.vim.replaceText("select 1"))
    await open(ui, monthly)
    assert.equal(textOf(ui), shown(monthly.text))
    ui.press("ctrl+o")
    assert.equal(textOf(ui), "select 1")
  })

  test("draws the chart of the buffer that is shown, without running it again", async () => {
    const ui = await connect()
    await open(ui, monthly)
    const before = drawn(ui)
    assert.ok(before)
    ui.update((state) => openObject(state, { kind: "query", title: "scratch" }, "select 1"))
    await ui.settle()
    assert.equal(drawn(ui), undefined)
    const { results } = ui.app.state.run
    assert.equal(results.length, 0)
    await press(ui, "ctrl+o")
    assert.deepEqual(drawn(ui), before)
    const { id } = ui.app.state.run.results[0] ?? { id: 0 }
    // Opened again from a panel, it is as it was left.
    ui.update((state) => showTab(state, "results"))
    await open(ui, monthly)
    assert.equal(ui.app.state.run.results[0]?.id, id)
    assert.deepEqual(drawn(ui), before)
    assert.equal(ui.app.state.buffers.list.length, 2)
  })

  test("does not run a text that was changed when it is opened again", async () => {
    const ui = await connect()
    ui.services.connections.current?.failNext(new Error("Too slow."))
    await open(ui, monthly)
    assert.equal(ui.app.state.run.results.length, 0)
    ui.update((state) => state.editor.vim.replaceText("-- @chart bar x=a y=b\nselect 2"))
    await open(ui, monthly)
    assert.equal(ui.app.state.run.results.length, 0)
    assert.equal(ui.app.state.focus, "sql")
    assert.equal(textOf(ui), "-- @chart bar x=a y=b\nselect 2")
  })

  test("leaves out the mark that some editors write first, and keeps it in the file", async () => {
    const ui = await connect()
    const marked = snippetOf(`\ufeff${monthly.text}`)
    ui.services.config.snippets.items = [marked]
    await open(ui, marked)
    assert.equal(textOf(ui), shown(monthly.text))
    await press(ui, "c", "l", "enter")
    assert.match(savedText(ui) ?? "", /^\ufeff-- @title Monthly sales\n-- @chart stacked-bar/)
    assert.equal(isModified(ui.app.state.editor), false)
  })
})
