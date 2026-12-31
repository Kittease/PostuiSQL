import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { openUiTest, type UiTest } from "../../../test/helpers/ui.ts"
import { computedField, createFakeServices, type FakeServices } from "../../core/fakes/index.ts"
import type { Report, ReportBlock } from "../../core/index.ts"

// Update the snapshots with:
//   node --test --test-update-snapshots src/ui/report/report-edit.test.ts
const asText = { serializers: [(value: string) => value] }

// The footer has the time of the day where the user is.
process.env.TZ = "UTC"

/** A block that shows the `n` of a query. */
function tile(n: number, row = 1): ReportBlock {
  return {
    title: `T${n}`,
    source: { kind: "sql", sql: `select ${n}` },
    chart: { type: "value", x: null, y: ["n"], series: null, decimals: null },
    row,
    width: 1,
  }
}

function reportOf(...blocks: ReportBlock[]): Report {
  return {
    scope: "repo",
    name: "numbers",
    title: "Numbers",
    refreshSeconds: null,
    params: [],
    blocks,
  }
}

/** Services whose shop answers `select 1`, `select 2`... with that number, under `n`. */
function servicesWith(...reports: Report[]): FakeServices {
  const services = createFakeServices()
  services.config.reports.items = reports
  for (const n of ["1", "2", "3", "4"]) {
    services.shop.respond(`select ${n}`, { fields: [computedField("n", 23)], rows: [[n]] })
  }
  return services
}

async function press(ui: UiTest, ...keys: string[]): Promise<void> {
  for (const key of keys) {
    ui.press(key)
    await ui.settle()
  }
}

/** The app with a report open, whose queries are over. */
async function openWith(
  services: FakeServices,
  { columns = 120, rows = 40, connected = true } = {},
): Promise<UiTest> {
  const ui = openUiTest({ columns, rows, services })
  await ui.settle()
  if (connected) {
    await press(ui, "enter")
  }
  ui.press(":")
  ui.terminal.type("report numbers")
  await press(ui, "enter")
  return ui
}

/** Lets the queries reach the fake, while it holds one back. */
async function reach(ui: UiTest): Promise<void> {
  for (let turn = 0; turn < 10; turn++) {
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
  ui.terminal.settle()
}

const opened = (ui: UiTest) => {
  const { report } = ui.app.state
  assert.ok(report.opened)
  return report.opened
}
const saved = (ui: UiTest) =>
  ui.services.config.reports.items.find(({ name }) => name === "numbers")
const titles = (ui: UiTest) => opened(ui).blocks.map(({ title }) => title)
const drawn = (ui: UiTest) => opened(ui).blocks.map(({ chart }) => chart?.tile?.text ?? null)
const message = (ui: UiTest) => ui.app.state.notifications.at(0)?.message ?? ""
const queries = ({ services }: UiTest) =>
  (services.connections.current?.statements ?? []).filter((sql) => /^select/i.test(sql))

for (const [columns, rows] of [
  [80, 24],
  [160, 50],
] as const) {
  test(`creating a report, then its first block, at ${columns}x${rows}`, async (t) => {
    const ui = openUiTest({ columns, rows, services: servicesWith() })
    await ui.settle()
    await press(ui, "enter", "g", "4")
    assert.match(ui.screen(), columns === 80 ? /n R new/ : /R new report/)
    await press(ui, "R")
    ui.terminal.type("numbers")
    t.assert.snapshot(ui.screen(), asText)
    await press(ui, "enter")
    t.assert.snapshot(ui.screen(), asText)
    await press(ui, "a")
    t.assert.snapshot(ui.screen(), asText)
    await press(ui, "enter")
    ui.terminal.type("select 1")
    t.assert.snapshot(ui.screen(), asText)
    await press(ui, "tab", "tab", "h", "tab", "tab")
    ui.terminal.type("n")
    await press(ui, "enter")
    t.assert.snapshot(ui.screen(), asText)
    assert.deepEqual(drawn(ui), ["1"])
  })
}

describe("creating", () => {
  test("a name that is taken is refused, and one of the other scope after a warning", async () => {
    const ui = openUiTest({ services: servicesWith(reportOf(tile(1))) })
    await ui.settle()
    await press(ui, "g", "4", "R")
    ui.terminal.type("numbers")
    await press(ui, "enter")
    assert.match(ui.screen(), /This name is already used there\./)
    await press(ui, "tab", "l", "enter")
    assert.match(ui.screen(), /Two reports with the same name/)
    await press(ui, "n")
    assert.match(ui.screen(), /Name +numbers/)
    assert.equal(ui.services.config.reports.items.length, 1)
    await press(ui, "enter", "y")
    assert.deepEqual(
      ui.services.config.reports.items.map(({ scope, name }) => `${scope}/${name}`),
      ["repo/numbers", "user/numbers"],
    )
    assert.equal(opened(ui).scope, "user")
  })

  test("a report created while the form is open is not emptied", async () => {
    const ui = openUiTest({ services: servicesWith() })
    await ui.settle()
    await press(ui, "g", "4", "R")
    ui.terminal.type("numbers")
    ui.services.config.reports.items = [reportOf(tile(1))]
    await press(ui, "enter")
    assert.match(ui.screen(), /A report with this name was created meanwhile\./)
    assert.equal(saved(ui)?.blocks.length, 1)
  })

  test("Escape creates nothing", async () => {
    const ui = openUiTest({ services: servicesWith() })
    await ui.settle()
    await press(ui, "g", "4", "R", "a", "escape")
    assert.deepEqual(ui.services.config.reports.items, [])
    assert.equal(ui.app.state.report.opened, null)
  })
})

describe("adding a block", () => {
  test("only runs the new one, in a row below the others", async () => {
    const ui = await openWith(servicesWith(reportOf(tile(1, 1), tile(2, 4))))
    await press(ui, "a", "enter")
    ui.terminal.type("select 3")
    await press(ui, "tab", "tab", "h", "tab", "tab")
    ui.terminal.type("n")
    await press(ui, "enter")
    assert.deepEqual(queries(ui), ["select 1", "select 2", "select 3"])
    assert.deepEqual(drawn(ui), ["1", "2", "3"])
    assert.deepEqual(titles(ui), ["T1", "T2", "Block 3"])
    assert.equal(saved(ui)?.blocks.at(2)?.row, 5)
    assert.equal(opened(ui).focused, 2)
  })

  test("a column that the chart needs is asked for, and nothing typed is lost", async () => {
    const ui = await openWith(servicesWith(reportOf()))
    await press(ui, "a", "enter")
    ui.terminal.type("select 1")
    await press(ui, "tab", "tab", "l", "enter")
    assert.match(ui.screen(), /This type of chart needs a column for X\./)
    assert.match(ui.screen(), /› X /)
    assert.match(ui.screen(), /SQL +select 1/)
    assert.deepEqual(saved(ui)?.blocks, [])
  })

  test("SQL that cannot run as a block is refused at once", async () => {
    const ui = await openWith(servicesWith(reportOf()))
    await press(ui, "a", "enter", "tab", "enter")
    assert.match(ui.screen(), /This cannot be empty\./)
    ui.terminal.type("select 1; select 2")
    await press(ui, "tab", "enter")
    assert.match(ui.screen(), /2 statements, and only one can/)
    await press(ui, "escape")
    assert.deepEqual(saved(ui)?.blocks, [])
  })

  test("while the report is refreshed, the new block runs after the others", async () => {
    const ui = await openWith(servicesWith(reportOf(tile(1), tile(2))))
    const connection = ui.services.connections.current
    connection?.pause()
    ui.press("r")
    await reach(ui)
    ui.press("a")
    await reach(ui)
    ui.press("enter")
    await reach(ui)
    ui.terminal.type("select 3")
    ui.press("tab", "tab", "h", "tab", "tab")
    ui.terminal.type("n")
    ui.press("enter")
    await reach(ui)
    assert.deepEqual(
      opened(ui).blocks.map(({ activity }) => activity),
      ["running", "waiting", "waiting"],
    )
    connection?.resume()
    await ui.settle()
    assert.deepEqual(queries(ui).slice(2), ["select 1", "select 2", "select 3"])
    assert.deepEqual(drawn(ui), ["1", "2", "3"])
  })

  test("without a connection, it waits for one", async () => {
    const ui = await openWith(servicesWith(reportOf()), { connected: false })
    await press(ui, "a", "enter")
    ui.terminal.type("select 1")
    await press(ui, "tab", "enter")
    assert.match(ui.screen(), /Not connected\. It runs once/)
    assert.equal(saved(ui)?.blocks.length, 1)
  })

  test("a new parameter is asked once, and kept in the file", async () => {
    const ui = await openWith(servicesWith(reportOf()))
    const add = async () => {
      await press(ui, "a", "enter")
      ui.terminal.type("select id from orders where status = :status")
      await press(ui, "tab", "enter")
    }
    await add()
    assert.match(ui.screen(), /Parameters of Numbers/)
    ui.terminal.type("paid")
    // Escape goes back to the form of the block.
    await press(ui, "escape")
    assert.match(ui.screen(), /New block/)
    assert.match(ui.screen(), /:status/)
    await press(ui, "tab", "enter")
    ui.terminal.type("paid")
    await press(ui, "enter")
    assert.deepEqual(saved(ui)?.params, [{ name: "status", value: "paid" }])
    assert.equal(opened(ui).values.get("status"), "paid")
    await add()
    assert.equal(ui.app.state.dialogs.length, 0)
    assert.equal(saved(ui)?.blocks.length, 2)
  })
})

describe("editing a block", () => {
  test("changes it in its place, and only runs that one", async () => {
    const ui = await openWith(servicesWith(reportOf(tile(1), tile(2), tile(3, 2))))
    await press(ui, "l", ">", "e")
    assert.match(ui.screen(), /Edit T2/)
    await press(ui, "backspace")
    ui.terminal.type("4")
    await press(ui, "tab", "enter")
    assert.deepEqual(queries(ui), ["select 1", "select 2", "select 3", "select 4"])
    assert.deepEqual(drawn(ui), ["1", "4", "3"])
    const block = saved(ui)?.blocks.at(1)
    assert.deepEqual(block?.source, { kind: "sql", sql: "select 4" })
    assert.deepEqual([block?.row, block?.width], [1, 2])
    assert.equal(opened(ui).focused, 1)
  })

  test("a new title does not run the query again", async () => {
    const ui = await openWith(servicesWith(reportOf(tile(1))))
    await press(ui, "e", "tab")
    ui.terminal.type("!")
    await press(ui, "enter")
    assert.deepEqual(titles(ui), ["T1!"])
    assert.deepEqual(drawn(ui), ["1"])
    assert.deepEqual(queries(ui), ["select 1"])
  })

  test("a block can take another snippet, even when its own is gone", async () => {
    const gone: ReportBlock = {
      title: "",
      source: { kind: "snippet", name: "gone" },
      chart: { type: "table", x: null, y: [], series: null, decimals: null },
      row: 1,
      width: 1,
    }
    const ui = await openWith(servicesWith(reportOf(gone)))
    await press(ui, "e")
    assert.match(ui.screen(), /Snippet +‹ gone ›/)
    await press(ui, "l", "enter")
    assert.deepEqual(saved(ui)?.blocks.at(0)?.source, {
      kind: "snippet",
      name: "revenue-by-month",
    })
    assert.deepEqual(titles(ui), ["revenue-by-month"])
    assert.equal(opened(ui).blocks.at(0)?.error, null)
  })
})

describe("removing a block", () => {
  test("asks first, and says what is lost", async () => {
    const ui = await openWith(servicesWith(reportOf(tile(1), tile(2))))
    await press(ui, "d", "d")
    assert.match(ui.screen(), /T1 will be removed from the report\. Its SQL is only there\./)
    await press(ui, "enter")
    assert.equal(saved(ui)?.blocks.length, 2)
    await press(ui, "d", "d", "y")
    assert.deepEqual(titles(ui), ["T2"])
    assert.equal(opened(ui).focused, 0)
    assert.equal(queries(ui).length, 2)
  })

  test("on an empty report, the keys of blocks do nothing", async () => {
    const ui = await openWith(servicesWith(reportOf()))
    await press(ui, "d", "d", "e", "H", "J", "K", "L", "<", ">")
    assert.equal(ui.app.state.dialogs.length, 0)
    assert.deepEqual(ui.app.state.notifications, [])
    assert.doesNotMatch(ui.screen(), /move|remove|refresh/)
    assert.match(ui.screen(), /a add a block/)
  })

  test("while it runs, the others still run", async () => {
    const ui = await openWith(servicesWith(reportOf(tile(1), tile(2))))
    const connection = ui.services.connections.current
    connection?.pause()
    ui.press("r")
    await reach(ui)
    ui.press("d", "d")
    await reach(ui)
    ui.press("y")
    await reach(ui)
    assert.deepEqual(titles(ui), ["T2"])
    connection?.resume()
    await ui.settle()
    assert.deepEqual(drawn(ui), ["2"])
    assert.equal(ui.app.state.report.refreshing, 0)
  })
})

describe("moving", () => {
  test("keeps the charts and the cursor on the block, and runs nothing", async () => {
    const ui = await openWith(servicesWith(reportOf(tile(1), tile(2), tile(3, 2))))
    await press(ui, "L", "J", ">")
    assert.deepEqual(titles(ui), ["T2", "T1", "T3"])
    assert.deepEqual(drawn(ui), ["2", "1", "3"])
    assert.equal(opened(ui).focused, 1)
    assert.equal(queries(ui).length, 3)
    assert.match(message(ui), /alone in its row/)
  })

  test("keys typed at once are all followed, and each one is saved", async () => {
    const ui = await openWith(servicesWith(reportOf(tile(1), tile(2), tile(3))))
    ui.press("L", "L", ">", ">")
    await ui.settle()
    assert.deepEqual(titles(ui), ["T2", "T3", "T1"])
    assert.deepEqual(
      saved(ui)?.blocks.map(({ width }) => width),
      [1, 1, 3],
    )
  })

  test("a width that cannot change says why", async () => {
    const ui = await openWith(servicesWith(reportOf(tile(1), tile(2))))
    await press(ui, "<")
    assert.match(message(ui), /cannot be narrower/)
  })
})

describe("a file that cannot be written", () => {
  test("leaves the screen as it was, and the next change is made", async () => {
    const ui = await openWith(servicesWith(reportOf(tile(1), tile(2))))
    const { reports } = ui.services.config
    const save = reports.save.bind(reports)
    reports.save = () => Promise.reject(new Error("The disk is full."))
    await press(ui, "L")
    assert.match(message(ui), /The disk is full\./)
    assert.deepEqual(titles(ui), ["T1", "T2"])
    // In the form, the reason is said there, and what was typed stays.
    await press(ui, "escape", "e", "tab")
    ui.terminal.type("!")
    await press(ui, "enter")
    assert.match(ui.screen(), /The disk is full\./)
    assert.match(ui.screen(), /Title +T1!/)
    reports.save = save
    await press(ui, "tab", "enter")
    assert.deepEqual(titles(ui), ["T1!", "T2"])
  })

  test("a report whose file is gone says so", async () => {
    const ui = await openWith(servicesWith(reportOf(tile(1), tile(2))))
    ui.services.config.reports.items = []
    await press(ui, "L")
    assert.match(message(ui), /its file is gone/)
    assert.deepEqual(ui.services.config.reports.items, [])
  })
})

test("a report can be changed on a read-only profile: no data is written", async () => {
  const ui = openUiTest({ services: servicesWith(reportOf(tile(1), tile(2))) })
  await ui.settle()
  await press(ui, "j", "j", "enter")
  assert.equal(ui.app.state.profile?.readOnly, true)
  ui.press(":")
  ui.terminal.type("report numbers")
  await press(ui, "enter", "L")
  assert.deepEqual(
    saved(ui)?.blocks.map(({ title }) => title),
    ["T2", "T1"],
  )
})
