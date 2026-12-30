import assert from "node:assert/strict"
import { join } from "node:path"
import { describe, test } from "node:test"
import { openUiTest, type UiTest } from "../../../test/helpers/ui.ts"
import { computedField, createFakeServices, type FakeServices } from "../../core/fakes/index.ts"
import {
  type ChartSpec,
  PgError,
  RefusedError,
  type Report,
  type ReportBlock,
  type ReportParam,
} from "../../core/index.ts"
import { focusPanel, notify, openObject } from "../actions.ts"
import { countDelayMs } from "../grid/rows.ts"
import { openTable } from "../open-table.ts"
import { darkTheme } from "../theme.ts"
import { rowLimit } from "./query.ts"
import { openReport } from "./report.ts"

// Update the snapshots with: node --test --test-update-snapshots src/ui/report/report.test.ts
const asText = { serializers: [(value: string) => value] }

// The footer has the time of the day where the user is.
process.env.TZ = "UTC"

const chart = (type: ChartSpec["type"], x: string | null, y: readonly string[]): ChartSpec => ({
  type,
  x,
  y,
  series: null,
  decimals: null,
})

/** A block that shows the `n` of a query. */
function tile(sql: string, row = 1, title = ""): ReportBlock {
  return { title, source: { kind: "sql", sql }, chart: chart("value", null, ["n"]), row, width: 1 }
}

interface ReportOptions {
  readonly name?: string
  readonly scope?: Report["scope"]
  readonly refreshSeconds?: number | null
  readonly params?: readonly ReportParam[]
}

function reportOf(blocks: readonly ReportBlock[], options: ReportOptions = {}): Report {
  const { name = "numbers", scope = "repo", refreshSeconds = null, params = [] } = options
  return { scope, name, title: "Numbers", refreshSeconds, params, blocks }
}

/** Services whose shop answers `select 1`, `select 2`... with that number, under `n`. */
function numberServices(report: Report): FakeServices {
  const services = createFakeServices()
  services.config.reports.items = [report]
  for (const n of ["1", "2", "3", "4"]) {
    services.shop.respond(`select ${n}`, { fields: [computedField("n", 23)], rows: [[n]] })
  }
  return services
}

interface Options {
  readonly columns?: number
  readonly rows?: number
  readonly services?: FakeServices
  readonly connected?: boolean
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

/** Lets the queries reach the fake, while it holds one back. */
async function reach(ui: UiTest): Promise<void> {
  for (let turn = 0; turn < 5; turn++) {
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
  ui.terminal.settle()
}

async function openApp(options: Options = {}): Promise<UiTest> {
  const { columns = 80, rows = 24, services = createFakeServices(), connected = true } = options
  const ui = openUiTest({ columns, rows, services })
  await ui.settle()
  if (connected) {
    await press(ui, "enter")
  }
  return ui
}

/** The app with a report open, whose queries are over. */
async function openWith(report: Report, options: Options = {}): Promise<UiTest> {
  const services = options.services ?? numberServices(report)
  const ui = await openApp({ ...options, services })
  await command(ui, `report ${report.name}`)
  return ui
}

const opened = (ui: UiTest) => {
  const { report } = ui.app.state
  assert.ok(report.opened)
  return report.opened
}
const messages = (ui: UiTest) => ui.app.state.notifications.map(({ message }) => message)
const errors = (ui: UiTest) => opened(ui).blocks.map(({ error }) => error)
const activities = (ui: UiTest) => opened(ui).blocks.map(({ activity }) => activity)
const drawn = (ui: UiTest) => opened(ui).blocks.map((block) => block.chart?.tile?.text ?? null)

/** The queries that reached the server, without the transactions around them. */
const queries = ({ services }: UiTest) =>
  (services.connections.current?.statements ?? []).filter((sql) => /^select/i.test(sql))

describe("the sample report", () => {
  for (const [columns, rows] of [
    [120, 40],
    [80, 24],
    [160, 50],
    [60, 16],
  ] as const) {
    test(`at ${columns}x${rows}`, async (t) => {
      const ui = await openApp({ columns, rows })
      await command(ui, "report sales-dashboard")
      t.assert.snapshot(ui.screen(), asText)
      assert.deepEqual(errors(ui), [null, null, null, null])
    })
  }

  test("takes the place of the SQL and Results panels, until it is closed", async () => {
    const ui = await openApp()
    await press(ui, "g", "5")
    const before = ui.screen()
    await command(ui, "report sales-dashboard")
    assert.equal(ui.app.state.focus, "results")
    assert.match(ui.screen(), /6 Report · Sales dashboard/)
    assert.match(ui.screen(), /shop-local › Sales dashboard/)
    assert.doesNotMatch(ui.screen(), /5 SQL|Structure|tabs/)
    await press(ui, "escape", "g", "5")
    assert.equal(ui.screen(), before)
  })

  test("the focus goes around the panels that are left", async () => {
    const ui = await openApp()
    await command(ui, "report sales-dashboard")
    const focusAfter = (key: string) => {
      ui.press(...key.split(" "))
      return ui.app.state.focus
    }
    assert.deepEqual(
      ["shift+tab", "tab", "tab", "shift+tab", "g 5", "ctrl+k", "ctrl+h", "ctrl+l"].map(focusAfter),
      ["queries", "results", "profiles", "results", "results", "results", "profiles", "results"],
    )
    const { tab } = ui.app.state
    ui.press("]")
    assert.equal(ui.app.state.tab, tab)
  })
})

describe("moving", () => {
  test("h, j, k and l go to the block on that side, and the box shows where", async () => {
    const ui = await openApp()
    await command(ui, "report sales-dashboard")
    const after = (key: string) => {
      ui.press(...key.split(" "))
      return opened(ui).focused
    }
    assert.deepEqual(
      ["l", "l", "j", "h", "k", "right", "down", "left", "up", "9 j", "9 l"].map(after),
      [1, 1, 3, 2, 0, 1, 3, 2, 0, 2, 3],
    )
    const at = ui.terminal.find("┏━ Orders per day")
    assert.ok(at)
    assert.equal(ui.terminal.cell(at.x, at.y).fg, darkTheme.focus)
    ui.press("tab")
    assert.equal(ui.terminal.find("┏"), null)
  })

  test("the blocks that do not fit come into view", async () => {
    const report = reportOf(
      ["1", "2", "3", "4"].map((n) => tile(`select ${n}`, Number(n), `T${n}`)),
    )
    const ui = await openWith(report, { columns: 60, rows: 16 })
    assert.match(ui.screen(), /T1/)
    assert.doesNotMatch(ui.screen(), /T3/)
    assert.match(ui.screen(), /↓ 2 blocks/)
    ui.press("j", "j")
    assert.match(ui.screen(), /T3/)
    assert.match(ui.screen(), /↑ 1 block · ↓ 1 block/)
    ui.press("j")
    assert.match(ui.screen(), /↑ 2 blocks +│/)
  })
})

describe("running", () => {
  test("a block that fails does not prevent the others from being drawn", async () => {
    const report = reportOf([
      tile("select 1"),
      tile("select nope", 2, "Broken"),
      tile("select 3", 3),
    ])
    const services = numberServices(report)
    services.shop.failOn(
      "nope",
      new PgError({
        severity: "ERROR",
        code: "42703",
        message: 'column "nope" does not exist',
        hint: "Try another",
      }),
    )
    const ui = await openWith(report, { services, columns: 120, rows: 40 })
    assert.deepEqual(drawn(ui), ["1", null, "3"])
    assert.match(ui.screen(), /Failed: column "nope" does not exist\. Hint: Try another\./)
    assert.match(ui.screen(), /1 of 3 blocks failed · refreshed 12:00:00/)
  })

  test("one after another, each in a transaction that can only read", async () => {
    const report = reportOf([1, 2, 3].map((n) => tile(`select ${n}`, n)))
    const ui = await openWith(report)
    assert.deepEqual(
      ui.services.connections.current?.statements,
      [1, 2, 3].flatMap((n) => ["BEGIN READ ONLY", `select ${n}`, "COMMIT"]),
    )
  })

  test("what runs, waits and is over can be seen", async () => {
    const report = reportOf([1, 2, 3].map((n) => tile(`select ${n}`, n)))
    const ui = await openApp({ services: numberServices(report), columns: 120, rows: 40 })
    const connection = ui.services.connections.current
    assert.ok(connection)
    connection.pause()
    ui.press(":")
    ui.terminal.type("report numbers")
    ui.press("enter")
    await reach(ui)
    assert.deepEqual(activities(ui), ["running", "waiting", "waiting"])
    assert.match(ui.screen(), /Running the query…/)
    assert.match(ui.screen(), /Waiting for its turn…/)
    assert.match(ui.screen(), /refreshing 1 of 3 /)
    assert.match(ui.screen(), /Refreshing Numbers: 1 of 3.* Ctrl\+c cancel/)
    connection.resume()
    await ui.settle()
    assert.deepEqual(activities(ui), ["idle", "idle", "idle"])
    connection.pause()
    ui.press("r")
    await reach(ui)
    assert.match(ui.screen(), /Block 1 \(running\)/)
    assert.match(ui.screen(), /Block 2 \(waiting\)/)
    assert.deepEqual(drawn(ui), ["1", "2", "3"])
    connection.resume()
    await ui.settle()
  })

  test("r runs every block again, and updates the time in the footer", async () => {
    const report = reportOf([tile("select 1"), tile("select 2")])
    const ui = await openWith(report)
    assert.match(ui.screen(), /2 blocks · refreshed 12:00:00/)
    ui.services.shop.respond("select 1", { fields: [computedField("n", 23)], rows: [["10"]] })
    ui.advance(65_000)
    await press(ui, "r")
    assert.deepEqual(queries(ui), ["select 1", "select 2", "select 1", "select 2"])
    assert.deepEqual(drawn(ui), ["10", "2"])
    assert.match(ui.screen(), /2 blocks · refreshed 12:01:05/)
  })

  test("Ctrl+c gives up the query that runs and those that wait", async () => {
    const report = reportOf([1, 2, 3].map((n) => tile(`select ${n}`, n)))
    const ui = await openWith(report)
    const connection = ui.services.connections.current
    connection?.pause()
    ui.advance(60_000)
    ui.press("r")
    await reach(ui)
    // Asked again meanwhile, it does not run twice.
    ui.press("r")
    assert.match(messages(ui).at(-1) ?? "", /already being refreshed/)
    ui.press("ctrl+c")
    connection?.resume()
    await ui.settle()
    assert.ok(messages(ui).some((message) => message.startsWith("Cancelled.")))
    assert.equal(queries(ui).length, 3)
    assert.deepEqual(activities(ui), ["idle", "idle", "idle"])
    // What was there stays, with its time.
    assert.deepEqual(drawn(ui), ["1", "2", "3"])
    assert.match(ui.screen(), /refreshed 12:00:00/)
    await press(ui, "r")
    assert.equal(queries(ui).length, 6)
    assert.match(ui.screen(), /refreshed 12:01:00/)
  })

  test("closing the report cancels its queries, and says nothing", async () => {
    const report = reportOf([tile("select 1"), tile("select 2")], { refreshSeconds: 5 })
    const ui = await openWith(report)
    const connection = ui.services.connections.current
    connection?.pause()
    ui.press("r")
    await reach(ui)
    ui.press("escape")
    connection?.resume()
    await ui.settle()
    assert.equal(ui.app.state.report.opened, null)
    assert.equal(ui.app.state.busy.length, 0)
    assert.deepEqual(messages(ui), [])
    ui.advance(60_000)
    await ui.settle()
    assert.equal(queries(ui).length, 2)
  })

  test("another report opened meanwhile runs once the first one has stopped", async () => {
    const report = reportOf([tile("select 1"), tile("select 2")])
    const other = reportOf([tile("select 3")], { name: "other" })
    const ui = await openWith(report)
    ui.services.config.reports.items = [report, other]
    const connection = ui.services.connections.current
    connection?.pause()
    ui.press("r")
    await reach(ui)
    ui.press(":")
    ui.terminal.type("report other")
    ui.press("enter")
    await reach(ui)
    assert.equal(opened(ui).name, "other")
    connection?.resume()
    await ui.settle()
    assert.deepEqual(drawn(ui), ["3"])
    assert.deepEqual(messages(ui), [])
    assert.equal(ui.app.state.report.refreshing, 0)
  })

  test("leaving just after closing it asks nothing about its transaction", async () => {
    const ui = await openWith(reportOf([tile("select 1")]))
    ui.services.connections.current?.pause()
    ui.press("r")
    await reach(ui)
    ui.press("escape", "q")
    assert.equal(ui.stops(), 1)
    assert.equal(ui.app.state.dialogs.length, 0)
    ui.services.connections.current?.resume()
    await ui.settle()
  })

  test("a report refreshes itself as often as its file says", async () => {
    const ui = await openWith(reportOf([tile("select 1")], { refreshSeconds: 60 }))
    assert.match(ui.screen(), /every 1 min/)
    ui.advance(59_000)
    await ui.settle()
    assert.equal(queries(ui).length, 1)
    ui.advance(1000)
    await ui.settle()
    assert.equal(queries(ui).length, 2)
    // One asked by the user starts the wait again.
    ui.advance(30_000)
    await press(ui, "r")
    ui.advance(59_000)
    await ui.settle()
    assert.equal(queries(ui).length, 3)
    ui.advance(1000)
    await ui.settle()
    assert.equal(queries(ui).length, 4)
    assert.match(ui.screen(), /refreshed 12:02:30/)
  })

  test("without a refresh in its file, it only runs when asked", async () => {
    const ui = await openWith(reportOf([tile("select 1")]))
    assert.doesNotMatch(ui.screen(), /every/)
    ui.advance(24 * 3600_000)
    await ui.settle()
    assert.equal(queries(ui).length, 1)
  })

  test("a query with more rows than are read says so", async () => {
    const report = reportOf([{ ...tile("select 1"), width: 1 }])
    const services = numberServices(report)
    const rows = Array.from({ length: rowLimit + 1 }, () => ["1"])
    services.shop.respond("select 1", { fields: [computedField("n", 23)], rows })
    const ui = await openWith(report, { services })
    assert.deepEqual(drawn(ui), ["10,000"])
    assert.match(ui.screen(), / first 10,000 rows /)
    services.shop.respond("select 1", {
      fields: [computedField("n", 23)],
      rows: rows.slice(1),
    })
    await press(ui, "r")
    assert.doesNotMatch(ui.screen(), /first 10,000 rows/)
  })
})

describe("what a report cannot run", () => {
  for (const [name, sql, error] of [
    ["a write", "delete from orders", /^A report can only read: cannot execute DELETE/],
    ["several statements", "select 1; select 2", /2 statements, and only one can run/],
    ["no statement", "-- nothing", /no statement/],
    ["a numbered parameter", "select $1", /\$1 cannot be given a value/],
    ["a transaction command", "commit", /COMMIT is refused here/],
  ] as const) {
    test(`${name} is the error of its block`, async () => {
      const ui = await openWith(reportOf([tile(sql), tile("select 2")]))
      assert.match(errors(ui)[0] ?? "", error)
      assert.deepEqual(drawn(ui), [null, "2"])
      assert.equal(ui.services.shop.find("orders")?.rows.length, createdOrders)
    })
  }

  test("a snippet that does not exist is the error of its block", async () => {
    const missing: ReportBlock = {
      title: "",
      source: { kind: "snippet", name: "gone" },
      chart: chart("value", null, ["n"]),
      row: 1,
      width: 1,
    }
    const ui = await openWith(reportOf([missing, tile("select 2")]))
    assert.match(errors(ui)[0] ?? "", /There is no usable snippet "gone"/)
    assert.deepEqual(drawn(ui), [null, "2"])
    await press(ui, "enter")
    assert.match(messages(ui).at(-1) ?? "", /no query to open/)
    assert.notEqual(ui.app.state.report.opened, null)
  })

  test("in a transaction of the user, nothing runs and the reason is given", async () => {
    const ui = await openApp({ services: numberServices(reportOf([tile("select 1")])) })
    await ui.services.connections.current?.query("begin")
    await command(ui, "report numbers")
    assert.match(messages(ui).at(-1) ?? "", /A transaction is open/)
    assert.deepEqual(queries(ui), [])
    await ui.services.connections.current?.query("rollback")
    await press(ui, "r")
    assert.deepEqual(drawn(ui), ["1"])
  })
})

const createdOrders = createFakeServices().shop.find("orders")?.rows.length

describe("the parameters", () => {
  const status = "select count(*) as n from orders where status = :status"
  const params = [{ name: "status", value: "paid" }]

  test("are asked once, and bound in every query", async () => {
    const report = reportOf([tile(status), tile(`${status} and id > :least`)], { params })
    const services = numberServices(report)
    const sent = [
      "select count(*) as n from orders where status = $1",
      "select count(*) as n from orders where status = $1 and id > $2",
    ]
    for (const sql of sent) {
      services.shop.respond(sql, { fields: [computedField("n", 20)], rows: [["7"]] })
    }
    const ui = await openWith(report, { services })
    assert.match(ui.screen(), /Parameters of Numbers/)
    assert.match(ui.screen(), /status +paid/)
    // `least` has no value yet: the form asks for it.
    ui.press("enter")
    assert.match(ui.screen(), /This cannot be empty\./)
    ui.terminal.type("3")
    await press(ui, "enter")
    assert.deepEqual(
      [...opened(ui).values],
      [
        ["status", "paid"],
        ["least", "3"],
      ],
    )
    assert.deepEqual(drawn(ui), ["7", "7"])
    await press(ui, "r")
    assert.equal(ui.app.state.dialogs.length, 0)
    assert.deepEqual(queries(ui), [...sent, ...sent])
  })

  test("nothing opens when the form is cancelled", async () => {
    const ui = await openWith(reportOf([tile(status)], { params }))
    await press(ui, "escape", "escape")
    assert.equal(ui.app.state.report.opened, null)
    assert.deepEqual(queries(ui), [])
  })

  test("the value of the report comes before the default of the snippet", async () => {
    const services = createFakeServices()
    const block = (name: string): ReportBlock => ({
      title: "",
      source: { kind: "snippet", name },
      chart: chart("value", null, ["n"]),
      row: 1,
      width: 1,
    })
    services.config.snippets.items = [
      {
        scope: "repo",
        name: "since",
        text: "select 1 where :since <> :until",
        title: null,
        description: null,
        params: [
          { name: "since", type: "date", defaultValue: "2026-01-01" },
          { name: "until", type: null, defaultValue: "2027-01-01" },
        ],
        chart: null,
      },
    ]
    const report = reportOf([block("since")], { params: [{ name: "since", value: "2026-06-01" }] })
    services.config.reports.items = [report]
    const ui = await openWith(report, { services })
    assert.match(ui.screen(), /since \(date\) +2026-06-01/)
    assert.match(ui.screen(), /until +2027-01-01/)
  })

  test("a value that is refused is told with the name of the parameter", async () => {
    const ui = await openWith(reportOf([tile("select 1 where 1 = :count")], { params: [] }))
    ui.terminal.type("x")
    ui.services.connections.current?.failNext(new Error("never seen"))
    ui.services.connections.current?.pause()
    ui.press("enter")
    await reach(ui)
    ui.press("ctrl+c")
    ui.services.connections.current?.resume()
    await ui.settle()
    // The first failure was not reached; this one is that of the query, after BEGIN.
    ui.services.shop.failOn(
      "$1",
      new RefusedError('$1: "x" is not a whole number.') as unknown as PgError,
    )
    await press(ui, "r")
    await press(ui, "r")
    assert.equal(errors(ui)[0], 'The parameter :count: "x" is not a whole number.')
  })
})

describe("the query of a block", () => {
  test("Enter opens it in the SQL panel, in place of the report", async () => {
    const ui = await openApp()
    await command(ui, "report sales-dashboard")
    await press(ui, "j", "enter")
    const { state } = ui.app
    assert.equal(state.report.opened, null)
    assert.equal(state.focus, "sql")
    assert.deepEqual(state.open, { kind: "query", title: "Revenue by month" })
    assert.match(state.editor.vim.buffer.text, /^-- @title Revenue by month/)
    assert.match(ui.screen(), /5 SQL · Revenue by month/)
  })

  test("leaves the statement that was typed in its own buffer", async () => {
    const ui = await openApp()
    ui.update((state) => focusPanel(state, "sql"))
    ui.press("i")
    ui.terminal.type("mine ")
    await press(ui, "escape", "escape")
    await command(ui, "report sales-dashboard")
    await press(ui, "enter")
    assert.equal(ui.app.state.report.opened, null)
    assert.match(ui.app.state.editor.vim.buffer.text, /AS revenue/)
    ui.press("ctrl+o")
    assert.equal(ui.app.state.editor.vim.buffer.text, "mine ")
  })

  test("going to a buffer closes the report that hides it", async () => {
    const ui = await openApp()
    ui.update((state) => {
      openObject(state, { kind: "query", title: "x" }, "select 1")
      openObject(state, { kind: "query", title: "y" }, "select 2")
    })
    for (const keys of [["ctrl+o"], ["g", "t"], ["g", "i"]]) {
      await command(ui, "report sales-dashboard")
      assert.notEqual(ui.app.state.report.opened, null)
      ui.press("g", "6", ...keys)
      assert.equal(ui.app.state.report.opened, null, keys.join())
      await ui.settle()
      ui.update((state) => openObject(state, { kind: "query", title: "z" }, "select 3"))
      ui.press("ctrl+o")
    }
  })

  test("a statement that the report hides does not run", async () => {
    const ui = await openApp()
    ui.update((state) => openObject(state, { kind: "query", title: "x" }, "select id from orders"))
    await command(ui, "report sales-dashboard")
    const before = queries(ui).length
    await command(ui, "run")
    assert.match(messages(ui).at(-1) ?? "", /A report hides the SQL panel/)
    assert.equal(queries(ui).length, before)
  })
})

describe("the connection", () => {
  test("a report opened before it runs once it is there", async () => {
    const services = numberServices(reportOf([tile("select 1")]))
    const ui = await openApp({ services, connected: false })
    await command(ui, "report numbers")
    assert.match(ui.screen(), /Not connected\. It runs once/)
    await press(ui, "g", "1", "enter")
    assert.deepEqual(drawn(ui), ["1"])
    assert.match(ui.screen(), /refreshed 12:00:00/)
  })

  test("another one makes the report run again, even while it runs", async () => {
    const ui = await openWith(reportOf([tile("select 1"), tile("select 2")]))
    const first = ui.services.connections.current
    first?.pause()
    ui.press("r")
    await reach(ui)
    ui.press("g", "1", "j", "enter")
    await reach(ui)
    await ui.settle()
    assert.equal(first?.closed, true)
    assert.equal(ui.app.state.profile?.name, "shop-staging")
    assert.deepEqual(errors(ui), [null, null])
    assert.deepEqual(drawn(ui), ["1", "2"])
    assert.deepEqual(queries(ui), ["select 1", "select 2"])
  })

  test("closing it forgets the charts, and stops the refreshes", async () => {
    const ui = await openWith(reportOf([tile("select 1")], { refreshSeconds: 5 }))
    await press(ui, "g", "1", "x")
    assert.deepEqual(drawn(ui), [null])
    assert.match(ui.screen(), /1 block · not refreshed/)
    ui.advance(60_000)
    await ui.settle()
    assert.deepEqual(errors(ui), [null])
    await press(ui, "g", "6", "r")
    assert.match(messages(ui).at(-1) ?? "", /^Not connected\./)
  })

  test("quitting while the report runs asks nothing about its transaction", async () => {
    const ui = await openWith(reportOf([tile("select 1")]))
    ui.services.connections.current?.pause()
    ui.press("r")
    await reach(ui)
    ui.services.connections.current?.resume()
    ui.press("q")
    assert.equal(ui.stops(), 1)
    assert.equal(ui.app.state.dialogs.length, 0)
    ui.app.detach()
    await ui.app.idle()
    assert.equal(ui.app.state.report.opened, null)
  })
})

describe("choosing a report", () => {
  test(":report alone lists those that can be opened", async () => {
    const services = createFakeServices()
    services.config.reports.items = [
      reportOf([tile("select 1")], { name: "a" }),
      reportOf([tile("select 2")], { name: "a", scope: "user" }),
      reportOf([tile("select 3")], { name: "b", scope: "user" }),
    ]
    const ui = await openApp({ services })
    await command(ui, "report")
    assert.match(ui.screen(), /Open a report/)
    assert.equal(ui.screen().match(/Numbers · a/g)?.length, 1)
    await press(ui, "j", "enter")
    assert.equal(opened(ui).name, "b")
    // Another one takes its place.
    await command(ui, "report a")
    assert.equal(opened(ui).blocks.at(0)?.sql, "select 1")
    // What names both the scope and the report opens that one.
    ui.app.run(() => openReport(ui.app, { scope: "user", name: "a" }))
    await ui.settle()
    assert.equal(opened(ui).blocks.at(0)?.sql, "select 2")
  })

  test("a name that does not exist, or no report at all, is told", async () => {
    const ui = await openApp()
    await command(ui, "report nope")
    assert.match(messages(ui)[0] ?? "", /There is no report "nope"/)
    ui.press("escape")
    ui.services.config.reports.items = []
    await command(ui, "report")
    assert.match(messages(ui).at(-1) ?? "", /There is no report yet/)
    assert.equal(ui.app.state.dialogs.length, 0)
  })

  test("the mistakes of its files are shown, and not those of the others", async () => {
    const services = numberServices(reportOf([tile("select 1")]))
    const problem = (file: string, message: string) => ({ file, line: null, key: null, message })
    const reports = join(services.config.directories.repo ?? "", "reports")
    services.config.reports.problems = [
      problem(join(reports, "numbers.toml"), "Block 2 has both query and sql."),
      problem(join(reports, "other.toml"), "Another mistake."),
      problem(join(reports, "broken.toml"), "This is not TOML."),
    ]
    const ui = await openApp({ services })
    await command(ui, "report numbers")
    assert.match(ui.screen(), /Problems in numbers/)
    assert.match(ui.screen(), /Block 2 has both query and sql\./)
    // The status line has it, as the Queries panel does not list that report.
    assert.doesNotMatch(ui.terminal.screen().slice(0, -2).join("\n"), /Another mistake/)
    await press(ui, "enter")
    assert.deepEqual(drawn(ui), ["1"])
    await command(ui, "report broken")
    const errors = ui.app.state.notifications.filter(({ level }) => level === "error")
    assert.deepEqual(
      errors.map(({ message }) => message),
      ["This is not TOML."],
    )
  })

  test("a report without blocks says how to add some", async () => {
    const ui = await openWith(reportOf([]))
    assert.match(ui.screen(), /This report has no block to show/)
    await press(ui, "j", "r", "enter")
    assert.deepEqual(queries(ui), [])
  })
})

test("Escape dismisses an error before it closes the report", async () => {
  const ui = await openWith(reportOf([tile("select 1")]))
  ui.update((state) => notify(state, "Something failed.", "error"))
  await press(ui, "escape")
  assert.deepEqual(messages(ui), [])
  assert.notEqual(ui.app.state.report.opened, null)
  await press(ui, "escape")
  assert.equal(ui.app.state.report.opened, null)
})

describe("the rows that a report hides", () => {
  const events = { schema: "audit", name: "events" }

  test("are not counted while its queries run", async () => {
    const report = reportOf([tile("select 1")])
    const ui = await openApp({ services: numberServices(report) })
    ui.update(() => openTable(ui.app, events))
    await ui.settle()
    const { grid } = ui.app.state
    const connection = ui.services.connections.current
    assert.ok(grid && connection)
    connection.pause()
    ui.advance(countDelayMs)
    // The count holds the connection. It is given up for the report.
    ui.press(":")
    ui.terminal.type("report numbers")
    ui.press("enter")
    await reach(ui)
    connection.resume()
    await ui.settle()
    assert.deepEqual(drawn(ui), ["1"])
    assert.equal(grid.rowCount, null)
    await press(ui, "escape")
    assert.match(ui.screen(), / row 1 of ~48000000 /)
  })

  test("come after its queries when a table is opened meanwhile", async () => {
    const report = reportOf([tile("select 1"), tile("select 2")])
    const ui = await openWith(report)
    const connection = ui.services.connections.current
    connection?.pause()
    ui.press("r")
    await reach(ui)
    ui.update(() => openTable(ui.app, events))
    await reach(ui)
    assert.equal(ui.app.state.report.opened, null)
    // The transaction of the report is not one that the user has to end.
    assert.doesNotMatch(ui.screen(), /transaction is open/)
    connection?.resume()
    await ui.settle()
    assert.equal(ui.app.state.report.refreshing, 0)
    assert.match(ui.screen(), / row 1 of ~48000000 · id bigint /)
    assert.deepEqual(messages(ui), [])
  })
})

for (const [columns, rows] of [
  [80, 24],
  [160, 50],
] as const) {
  test(`the wheel scrolls the blocks at ${columns}x${rows}, and a click gives the focus`, async () => {
    const blocks = Array.from({ length: 20 }, (_, index) =>
      tile("select 1 as n", index + 1, `Block ${index + 1}`),
    )
    const ui = await openWith(reportOf(blocks), { columns, rows })
    ui.press("g", "1")
    const x = columns - 10
    for (let turn = 0; turn < blocks.length; turn++) {
      ui.terminal.wheel(x, 5, "down")
    }
    assert.match(ui.screen(), /Block 20/)
    assert.doesNotMatch(ui.screen(), /Block 1 /)
    assert.equal(ui.app.state.focus, "profiles")
    for (let turn = 0; turn < blocks.length; turn++) {
      ui.terminal.wheel(x, 5, "up")
    }
    assert.match(ui.screen(), /Block 1 /)
    ui.terminal.click(x, 5)
    assert.equal(ui.app.state.focus, "results")
  })
}
