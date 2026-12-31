import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { describe, test } from "node:test"
import { openUiTest, type UiTest } from "../../../test/helpers/ui.ts"
import type { FakeServices } from "../../core/fakes/index.ts"
import { PgError, type ThemeName, themeNames } from "../../core/index.ts"
import { focusPanel, openObject } from "../actions.ts"
import { openTable } from "../open-table.ts"
import type { PanelId } from "../state.ts"
import { themes } from "../theme.ts"
import { deepPlan, planText, servicesWithPlan } from "./testing.ts"

// Update the snapshots with: node --test --test-update-snapshots src/ui/explain/explain.test.ts
const asText = { serializers: [(value: string) => value] }

const join = "select o.id from orders o join customers c on c.id = o.customer_id"
const update = "update orders set total = 0"
const joinPlan = readFileSync(
  new URL("../../../test/fixtures/explain/hash-join.json", import.meta.url),
  "utf8",
)
const flags = planText({
  type: "Nested Loop",
  ms: 12.5,
  rows: 140_000,
  expected: 2000,
  below: [
    { type: "Seq Scan", ms: 2, rows: 1000, expected: 1000 },
    { type: "Index Scan", ms: 0.01, loops: 1000, rows: 140, expected: 2 },
    { type: "Materialize", loops: 0, rows: 0 },
  ],
})

interface Options {
  readonly sql?: string
  readonly columns?: number
  readonly rows?: number
  /** Which profile of the sample to connect to, or null for none. The third is read-only. */
  readonly profile?: number | null
  readonly focus?: PanelId
  readonly theme?: ThemeName
}

/** The app with `sql` in the SQL panel, on a server that gives `plan` for it. */
async function open(plan: string, options: Options = {}): Promise<UiTest> {
  const { sql = join, columns = 80, rows = 24, profile = 0, focus = "results" } = options
  const services: FakeServices = servicesWithPlan(sql, plan)
  const ui = openUiTest({ columns, rows, services, theme: options.theme })
  await ui.settle()
  if (profile !== null) {
    ui.press("g", "g", ...Array<string>(profile).fill("j"), "enter")
    await ui.settle()
  }
  ui.update((state) => {
    openObject(state, { kind: "query", title: "scratch" }, sql)
    focusPanel(state, focus)
  })
  return ui
}

async function command(ui: UiTest, line: string): Promise<void> {
  ui.press(":")
  ui.terminal.type(line)
  ui.press("enter")
  await ui.settle()
}

const messages = (ui: UiTest) => ui.app.state.notifications.map(({ message }) => message)
const sent = (ui: UiTest) => ui.services.connections.current?.statements ?? []
const hints = (ui: UiTest) => ui.terminal.screen().at(-1) ?? ""
const line = (ui: UiTest, pattern: RegExp) =>
  ui.terminal.screen().find((text) => pattern.test(text)) ?? ""

for (const [columns, rows] of [
  [80, 24],
  [160, 50],
] as const) {
  test(`a plan at ${columns}x${rows}: measured, only planned, and one of its nodes`, async (t) => {
    const ui = await open(flags, { columns, rows })
    await command(ui, "explain analyze")
    ui.press("j", "j")
    t.assert.snapshot(ui.screen(), asText)
    ui.press("enter")
    t.assert.snapshot(ui.screen(), asText)
    const planned = await open(
      planText({
        type: "Sort",
        cost: 20,
        loops: null,
        below: [{ type: "Seq Scan", cost: 15, loops: null }],
      }),
      { columns, rows },
    )
    await command(planned, "explain")
    t.assert.snapshot(planned.screen(), asText)
  })
}

describe("the legend of the bars", () => {
  for (const [columns, rows] of [
    [80, 24],
    [160, 50],
  ] as const) {
    test(`has a cell of each part as the bars draw it, in every theme, at ${columns}x${rows}`, async () => {
      for (const theme of themeNames) {
        for (const asked of ["explain", "explain analyze"]) {
          const ui = await open(flags, { columns, rows, theme })
          await command(ui, asked)
          // The row under the cursor has colours of its own.
          ui.press("G")
          const { terminal } = ui
          const legend = terminal.find("█ own ░ below")
          const node = terminal.find("Nested Loop")
          assert.ok(legend && node, `${theme}\n${ui.screen()}`)
          const bar = (terminal.screen()[node.y] ?? "").indexOf("█░")
          assert.ok(bar > legend.x + "█ own ░ below".length, "the legend is beside the bars")
          const own = terminal.cell(legend.x, legend.y)
          const below = terminal.cell(legend.x + "█ own ".length, legend.y)
          assert.deepEqual(own, terminal.cell(bar, node.y), theme)
          assert.deepEqual(below, terminal.cell(bar + 1, node.y), theme)
          assert.deepEqual([own.fg, below.fg], [themes[theme].focus, themes[theme].muted], theme)
        }
      }
    })
  }

  test("is whole or left out, whatever the width, and the other titles stay", async () => {
    const seen = new Set<boolean>()
    for (let columns = 60; columns <= 100; columns++) {
      const ui = await open(flags, { columns })
      await command(ui, "explain analyze")
      const heading = line(ui, /│ Node .* Time /)
      assert.match(
        heading,
        /│ Node {2,}(█ own ░ below {2,})?Time( {2}plan→actual)? │$/,
        `${columns}`,
      )
      const bars = /█/.test(line(ui, /Nested Loop/))
      const legend = heading.includes("own")
      assert.ok(bars || !legend, `${columns}: a legend without bars`)
      if (bars) {
        seen.add(legend)
      }
    }
    assert.deepEqual([...seen].sort(), [false, true])
  })
})

describe("the command", () => {
  test(":explain plans the statement without running it, from any panel", async () => {
    const ui = await open(joinPlan, { focus: "schema" })
    await command(ui, "explain")
    assert.deepEqual(sent(ui), [`EXPLAIN (FORMAT JSON) ${join}`])
    assert.equal(ui.app.state.tab, "explain")
    assert.equal(ui.app.state.focus, "schema")
    assert.deepEqual(messages(ui), [])
  })

  test(":explain analyze runs the statement in a transaction it rolls back", async () => {
    const ui = await open(joinPlan, { sql: update })
    await command(ui, "explain analyze")
    assert.deepEqual(sent(ui), [
      "BEGIN",
      `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${update}`,
      "ROLLBACK",
    ])
    assert.deepEqual(messages(ui), ["Measured in 4.44 ms. What it changed was undone."])
  })

  test("the total is the time of the root", async () => {
    const ui = await open(joinPlan)
    await command(ui, "explain analyze")
    assert.match(line(ui, /Total/), /Total 4\.44 ms/)
    assert.match(line(ui, /Hash Join/), / 4\.44 ms/)
  })

  test("the statement is the one under the cursor, or the one selected", async () => {
    const ui = await open(joinPlan, { sql: update, focus: "sql" })
    ui.update((state) => {
      openObject(state, { kind: "query", title: "scratch" }, `select 1;\n${update};`)
      state.editor.vim.moveTo({ line: 1, column: 3 })
    })
    await command(ui, "explain")
    assert.deepEqual(sent(ui), [`EXPLAIN (FORMAT JSON) ${update}`])
    ui.press("g", "g", "V", "j")
    await command(ui, "explain")
    assert.deepEqual(messages(ui), [
      "There are several in the selection. Select the one to explain.",
    ])
    assert.equal(ui.app.state.mode, "normal")
    ui.press("G", "V")
    await command(ui, "explain")
    assert.equal(sent(ui).length, 2)
  })

  test("the values of the parameters are asked for, and sent beside the statement", async () => {
    const ui = await open(joinPlan, { sql: "select id from orders where total > $1" })
    const sql = "select id from orders where total > :least"
    ui.update((state) => openObject(state, { kind: "query", title: "scratch" }, sql))
    await command(ui, "explain")
    assert.match(ui.screen(), /Parameter/)
    ui.press("escape")
    await ui.settle()
    assert.deepEqual(sent(ui), [])
    assert.equal(ui.app.state.run.running, false)
    await command(ui, "explain")
    ui.terminal.type("20")
    ui.press("enter")
    await ui.settle()
    assert.deepEqual(sent(ui), ["EXPLAIN (FORMAT JSON) select id from orders where total > $1"])
    assert.equal(ui.app.state.explain.shown?.sql, sql)
  })

  test("another word than analyze is refused", async () => {
    const ui = await open(joinPlan)
    await command(ui, "explain verbose")
    assert.deepEqual(sent(ui), [])
    assert.match(messages(ui)[0] ?? "", /does not know "verbose"/)
  })
})

describe("what cannot be explained", () => {
  test("a write is not measured on a read-only profile, and can be planned", async () => {
    const ui = await open(joinPlan, { sql: update, profile: 2 })
    assert.equal(ui.app.state.profile?.readOnly, true)
    await command(ui, "explain analyze")
    assert.deepEqual(sent(ui), [])
    assert.match(
      messages(ui)[0] ?? "",
      /^This profile is read-only, and :explain analyze would run/,
    )
    await command(ui, "explain")
    assert.equal(ui.app.state.explain.shown?.sql, update)
  })

  test("nothing is sent without a statement or a connection, or with a numbered parameter", async () => {
    const cases: [options: Options, message: RegExp][] = [
      [{ sql: "-- nothing" }, /There is no statement to explain/],
      [{ profile: null }, /Not connected/],
      [{ sql: "select $1" }, /\$1 cannot be given a value/],
    ]
    for (const [options, message] of cases) {
      const ui = await open(joinPlan, options)
      await command(ui, "explain")
      assert.match(messages(ui)[0] ?? "", message)
      assert.deepEqual(sent(ui), [])
    }
  })

  test("an error puts the cursor where the server says, and keeps the plan before", async () => {
    const ui = await open(joinPlan, { focus: "sql" })
    await command(ui, "explain")
    const position = "EXPLAIN (FORMAT JSON) select ".length + 1
    const message = 'column "nope"\ndoes not exist'
    const failure = new PgError({ severity: "ERROR", code: "42703", message, position })
    ui.services.shop.failOn("nope", failure)
    ui.update((state) => state.editor.vim.replaceText("select 1;\nselect nope"))
    ui.press("j")
    await command(ui, "explain")
    assert.deepEqual(messages(ui), ['column "nope" does not exist'])
    assert.deepEqual(ui.app.state.editor.vim.buffer.cursor, { line: 1, column: 7 })
    assert.equal(ui.app.state.explain.shown?.sql, join)
    assert.equal(ui.app.state.run.running, false)
  })
})

test("Ctrl+c cancels, and nothing else runs meanwhile", async () => {
  const ui = await open(joinPlan)
  ui.services.connections.current?.pause()
  ui.press(":")
  ui.terminal.type("explain analyze")
  ui.press("enter")
  await new Promise<void>((resolve) => setImmediate(resolve))
  ui.terminal.settle()
  assert.match(hints(ui), /Measuring the statement/)
  ui.press(":")
  ui.terminal.type("explain")
  ui.press("enter")
  assert.match(messages(ui)[0] ?? "", /still running/)
  ui.update((state) => {
    state.notifications = []
  })
  ui.press("ctrl+c")
  ui.services.connections.current?.resume()
  await ui.settle()
  assert.deepEqual(messages(ui), ["Cancelled."])
  assert.equal(ui.app.state.explain.shown, null)
  assert.equal(ui.app.state.run.running, false)
})

test("a statement that the server stopped for its time is an error, not a cancellation", async () => {
  const ui = await open(joinPlan)
  const message = "canceling statement due to statement timeout"
  ui.services.shop.failOn("EXPLAIN", new PgError({ severity: "ERROR", code: "57014", message }))
  await command(ui, "explain analyze")
  assert.deepEqual(messages(ui), [message])
})

test("a count of the rows asked for with G is given up, to leave the connection to the plan", async () => {
  const ui = await open(joinPlan)
  ui.update(() => openTable(ui.app, { schema: "audit", name: "events" }))
  await ui.settle()
  ui.update((state) => state.editor.vim.replaceText(join))
  const { grid } = ui.app.state
  const connection = ui.services.connections.current
  connection?.pause()
  ui.press("G")
  ui.press(":")
  ui.terminal.type("explain")
  ui.press("enter")
  connection?.resume()
  await ui.settle()
  assert.equal(ui.app.state.explain.shown?.sql, join)
  assert.equal(grid?.isClosed, false)
  assert.equal(grid?.rowCount, null)
})

test("a report that is open hides the plan and its keys, and refuses to explain", async () => {
  const ui = await open(joinPlan)
  await command(ui, "explain")
  await command(ui, "report sales-dashboard")
  assert.notEqual(ui.app.state.report.opened, null)
  const before = sent(ui).filter((sql) => sql.startsWith("EXPLAIN"))
  assert.equal(before.length, 1)
  await command(ui, "explain analyze")
  assert.match(messages(ui).at(-1) ?? "", /A report hides the SQL panel/)
  assert.deepEqual(
    sent(ui).filter((sql) => sql.startsWith("EXPLAIN")),
    before,
  )
  const cursor = ui.app.state.explain.list.cursor
  ui.press("j", "y")
  await ui.settle()
  assert.equal(ui.app.state.explain.list.cursor, cursor)
  assert.doesNotMatch(hints(ui), /copy the plan/)
  assert.doesNotMatch(messages(ui).join(), /[Cc]opied/)
})

describe("the tab", () => {
  test("a plan deeper than the panel scrolls", async () => {
    const ui = await open(deepPlan(40))
    await command(ui, "explain analyze")
    assert.match(ui.screen(), /Node 1 /)
    assert.doesNotMatch(ui.screen(), /Node 40/)
    ui.press("G")
    // The deepest nodes have their depth in place of an indentation without room.
    assert.match(line(ui, /Node 40/), /39› Node 40 .* 1\.00 ms/)
    assert.doesNotMatch(ui.screen(), /Node 1 /)
    // What the columns are stays in view.
    assert.match(ui.screen(), /Total 40\.0 ms/)
    ui.press("ctrl+u", "g", "g")
    assert.match(ui.screen(), /Node 1 /)
  })

  test("Enter shows all of a node, and y copies the plan as the server sent it", async () => {
    const ui = await open(joinPlan)
    await command(ui, "explain analyze")
    ui.press("enter")
    assert.match(ui.screen(), /Hash Cond: \(o\.customer_id = c\.id\)/)
    ui.press("escape", "y")
    await ui.settle()
    assert.equal(ui.services.clipboard.text, joinPlan)
    assert.equal(messages(ui).at(-1), "Copied the plan as JSON.")
  })

  test("y says why it cannot copy, and is left alone in the other tabs", async () => {
    const ui = await open(joinPlan)
    ui.update((state) => {
      state.tab = "explain"
    })
    assert.match(ui.screen(), /No plan yet/)
    assert.doesNotMatch(hints(ui), /copy the plan/)
    ui.press("y")
    assert.deepEqual(messages(ui), ["There is no plan to copy. Type :explain first."])
    const chart = await open(joinPlan)
    chart.update((state) => {
      state.tab = "chart"
    })
    chart.press("y")
    assert.deepEqual(messages(chart), [])
  })

  test("the cursor stays on its node when the same statement is explained again", async () => {
    const ui = await open(joinPlan)
    await command(ui, "explain")
    ui.press("j", "j")
    await command(ui, "explain analyze")
    assert.equal(ui.app.state.explain.list.cursor, 2)
  })

  test("a rule can leave nothing to plan", async () => {
    const ui = await open("[]")
    await command(ui, "explain")
    assert.match(ui.screen(), /There is no plan/)
    ui.press("j", "enter")
  })

  test("the plan goes with the connection", async () => {
    const ui = await open(joinPlan)
    await command(ui, "explain")
    ui.press("g", "1", "x")
    await ui.settle()
    assert.equal(ui.app.state.profile, null)
    assert.equal(ui.app.state.explain.shown, null)
  })
})

for (const [columns, rows] of [
  [80, 24],
  [160, 50],
] as const) {
  test(`the mouse points at the nodes, below their heading, at ${columns}x${rows}`, async () => {
    const ui = await open(deepPlan(60), { columns, rows })
    await command(ui, "explain analyze")
    const { list } = ui.app.state.explain
    const place = ui.terminal.find("Node 4 ")
    assert.ok(place, ui.screen())
    ui.press("g", "1")
    ui.terminal.click(place.x, place.y)
    assert.deepEqual([ui.app.state.focus, list.cursor], ["results", 3])
    const top = ui.terminal.find("Node 1 ")
    assert.ok(top)
    ui.terminal.click(place.x, top.y - 2)
    assert.equal(list.cursor, 3, "the heading is no node")
    ui.press("g", "1")
    for (let turn = 0; turn < 20; turn++) {
      ui.terminal.wheel(place.x, place.y, "down")
    }
    assert.match(ui.screen(), /Node 60 /)
    assert.equal(ui.app.state.focus, "profiles")
  })
}

test("each buffer has its own plan, which goes to the one it was asked in", async () => {
  const ui = await open(joinPlan)
  const plan = () => ui.app.state.explain.shown
  await command(ui, "explain")
  ui.press("j")
  await command(ui, "new")
  assert.equal(plan(), null)
  assert.equal(ui.app.state.tab, "results")
  ui.press("ctrl+o")
  assert.equal(plan()?.sql, join)
  assert.equal(ui.app.state.explain.list.cursor, 1)
  assert.equal(ui.app.state.tab, "explain")

  // The other one is shown before the plan is there.
  assert.equal(plan()?.analyzed, false)
  const connection = ui.services.connections.current
  connection?.pause()
  ui.press(":")
  ui.terminal.type("explain analyze")
  ui.press("enter")
  ui.press("ctrl+i")
  assert.equal(ui.app.state.open?.kind, "query")
  const other = ui.app.state.buffers.active
  connection?.resume()
  await ui.settle()
  assert.equal(ui.app.state.buffers.active, other)
  assert.equal(plan(), null)
  assert.equal(ui.app.state.tab, "results")
  ui.press("ctrl+o")
  assert.equal(plan()?.analyzed, true)

  // The plans of the buffers behind go with the connection too.
  ui.press("ctrl+i")
  ui.press("g", "1", "x")
  await ui.settle()
  ui.press("ctrl+o")
  assert.equal(plan(), null)
})
