import assert from "node:assert/strict"
import { performance } from "node:perf_hooks"
import { describe, test } from "node:test"
import { timeLimit } from "../../../test/helpers/speed.ts"
import { openUiTest, type UiTest } from "../../../test/helpers/ui.ts"
import { computedField, createFakeServices } from "../../core/fakes/index.ts"
import { type ChartSpec, PgError, type Report, type ReportBlock } from "../../core/index.ts"
import { doubleClickMs } from "../mouse.ts"
import { rowLimit } from "./query.ts"

// Update the snapshots with: node --test --test-update-snapshots src/ui/report/zoom.test.ts
const asText = { serializers: [(value: string) => value] }

process.env.TZ = "UTC"

const sizes = [
  [80, 24],
  [160, 50],
] as const

interface BlockOptions {
  readonly x?: string | null
  readonly y?: readonly string[]
  readonly series?: string | null
  readonly row?: number
}

function blockOf(
  title: string,
  type: ChartSpec["type"],
  sql: string,
  { x = null, y = ["n"], series = null, row = 1 }: BlockOptions = {},
): ReportBlock {
  const chart: ChartSpec = { type, x, y, series, decimals: null }
  return { title, source: { kind: "sql", sql }, chart, row, width: 1 }
}

const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun"]
/** The columns of the wide table, besides the first one. */
const names = Array.from({ length: 12 }, (_, index) => `column_${index + 1}`)

const byMonth = { x: "month", y: ["n"] }
// The file does not have the blocks in the order of their rows: the last one is drawn first.
const blocks: readonly ReportBlock[] = [
  blockOf("People", "table", "select people", { y: [], row: 2 }),
  blockOf("Bars", "bar", "select months", { ...byMonth, row: 2 }),
  blockOf("Area", "area", "select months", { ...byMonth, row: 3 }),
  blockOf("Stacked", "stacked-bar", "select split", { ...byMonth, series: "kind", row: 3 }),
  blockOf("Broken", "line", "select nope", { ...byMonth, row: 4 }),
  blockOf("Total", "value", "select total", { row: 1 }),
]

const report: Report = {
  scope: "repo",
  name: "zoom",
  title: "Zoom",
  refreshSeconds: null,
  params: [],
  blocks,
}

function servicesOf(used: Report) {
  const services = createFakeServices()
  services.config.reports.items = [used]
  const { shop } = services
  shop.respond("select total", { fields: [computedField("n", 23)], rows: [["1234"]] })
  shop.respond("select months", {
    fields: [computedField("month", 25), computedField("n", 23)],
    rows: months.map((month, index) => [month, String((index + 1) * 10)]),
  })
  shop.respond("select split", {
    fields: [computedField("month", 25), computedField("kind", 25), computedField("n", 23)],
    rows: months.flatMap((month, index) => [
      [month, "new", String((index + 1) * 10)],
      [month, "old", "15"],
    ]),
  })
  shop.respond("select people", peopleOf(1000))
  const message = 'column "nope" does not exist'
  shop.failOn("nope", new PgError({ severity: "ERROR", code: "42703", message }))
  return services
}

/** Rows whose last ones have more decimals and a longer text than the first ones. */
function peopleOf(count: number) {
  return {
    fields: [computedField("id", 1700), ...names.map((name) => computedField(name, 25))],
    rows: Array.from({ length: count }, (_, row) => [
      row < 900 ? String(row + 1) : `${row + 1}.25`,
      ...names.map((_, column) => (column === 1 ? null : `r${row + 1}c${column + 1}`)),
    ]),
  }
}

async function press(ui: UiTest, ...keys: string[]): Promise<void> {
  ui.press(...keys)
  await ui.settle()
}

async function openWith(
  [columns, rows]: readonly [number, number],
  used: Report = report,
): Promise<UiTest> {
  const ui = openUiTest({ columns, rows, services: servicesOf(used) })
  await ui.settle()
  await press(ui, "enter")
  ui.press(":")
  ui.terminal.type("report zoom")
  await press(ui, "enter")
  return ui
}

const opened = (ui: UiTest) => {
  const { report: state } = ui.app.state
  assert.ok(state.opened)
  return state.opened
}

/** Puts the cursor on a block, then shows it alone. */
async function zoom(ui: UiTest, title: string): Promise<void> {
  ui.update(() => {
    const state = opened(ui)
    state.focused = state.blocks.findIndex((block) => block.title === title)
    assert.ok(state.focused >= 0)
  })
  await press(ui, "z")
}

/** Lets the queries reach the fake, while it holds one back. */
async function reach(ui: UiTest): Promise<void> {
  for (let turn = 0; turn < 5; turn++) {
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
  ui.terminal.settle()
}

for (const size of sizes) {
  const [, height] = size
  /** The rows of the table in view: all but the borders, the names, what is in view and two lines. */
  const page = height - 6

  describe(`at ${size.join("x")}`, () => {
    for (const [title, place] of [
      ["Total", 1],
      ["People", 2],
      ["Bars", 3],
      ["Area", 4],
      ["Stacked", 5],
      ["Broken", 6],
    ] as const) {
      test(`z shows ${title} alone, and all the blocks again`, async (t) => {
        const ui = await openWith(size)
        await zoom(ui, title)
        const { focused } = opened(ui)
        t.assert.snapshot(ui.screen(), asText)
        assert.match(ui.screen(), new RegExp(`6 Report · ${title} `))
        assert.match(ui.screen(), new RegExp(` block ${place} of 6 · refreshed 12:00:00 `))
        assert.match(ui.screen(), /Esc all blocks/)
        for (const key of ["z", "escape"]) {
          ui.press(key)
          assert.equal(opened(ui).zoom, null)
          assert.equal(opened(ui).focused, focused)
          assert.match(ui.screen(), /6 Report · Zoom /)
          assert.match(ui.screen(), new RegExp(`┏━ ${title} `))
          ui.press("z")
          assert.notEqual(opened(ui).zoom, null)
        }
        // From the blocks, Escape closes the report as before.
        ui.press("escape", "escape")
        assert.equal(ui.app.state.report.opened, null)
      })
    }

    test("h, j, k and l scroll the table, and stay on its block", async () => {
      const ui = await openWith(size)
      await zoom(ui, "People")
      const { focused } = opened(ui)
      const shows = (first: number) =>
        assert.match(ui.screen(), new RegExp(`rows ${first}-${first + page - 1} of 1,000`))
      shows(1)
      ui.press("j")
      shows(2)
      ui.press("5", "j", "k")
      shows(6)
      ui.press("ctrl+f")
      shows(6 + page)
      ui.press("ctrl+b", "ctrl+d")
      shows(6 + page / 2)
      ui.press("ctrl+u", "g", "g", "k")
      shows(1)
      ui.press("5", "0", "0", "G")
      shows(500)
      ui.press("G", "j")
      assert.match(ui.screen(), new RegExp(`rows ${1001 - page}-1,000 of 1,000`))
      // Beyond the rows that are prepared, with the decimals of the longest number.
      assert.match(ui.screen(), /1,000\.25 {2}r1000c1/)
      ui.press("k")
      shows(1000 - page)

      assert.match(ui.screen(), /columns 1-\d+ of 13/)
      ui.press("l")
      assert.match(ui.screen(), /columns 2-\d+ of 13/)
      assert.doesNotMatch(ui.screen(), / id /)
      ui.press("$", "l")
      assert.match(ui.screen(), /columns \d+-13 of 13/)
      assert.match(ui.screen(), /column_12/)
      ui.press("h")
      assert.doesNotMatch(ui.screen(), /columns \d+-13 of 13/)
      ui.press("0")
      assert.match(ui.screen(), /columns 1-\d+ of 13/)
      assert.equal(opened(ui).focused, focused)
    })

    test("n and p show the next and the previous block, as they are read", async () => {
      const ui = await openWith(size)
      await zoom(ui, "Total")
      const after = (...keys: string[]) => {
        ui.press(...keys)
        return opened(ui).blocks.at(opened(ui).focused)?.title
      }
      assert.deepEqual(
        [["p"], ["n"], ["n"], ["2", "n"], ["9", "n"], ["n"], ["p"], ["9", "p"]].map((keys) =>
          after(...keys),
        ),
        ["Total", "People", "Bars", "Stacked", "Broken", "Broken", "Stacked", "Total"],
      )
      // Another block starts from its first row.
      ui.press("n", "j", "n", "p")
      assert.match(ui.screen(), /rows 1-/)
    })

    test("+ gives it the whole screen, before or after", async () => {
      for (const keys of [
        ["+", "z"],
        ["z", "+"],
      ]) {
        const ui = await openWith(size)
        ui.update(() => {
          opened(ui).focused = 1
        })
        ui.press(...keys)
        const lines = ui.terminal.screen()
        assert.match(lines[0] ?? "", /^╭─ 6 Report · Bars ─+╮$/)
        assert.match(lines[height - 3] ?? "", /^╰─+ block 3 of 6 · refreshed 12:00:00 ─╯$/)
        // Each one goes back on its own.
        ui.press("escape")
        assert.match(ui.screen(), /^╭─ 6 Report · Zoom ─+╮\n/)
        ui.press("+")
        assert.match(ui.screen(), /1 Profiles/)
      }
    })

    test("a click goes to a block, and a double click shows it alone", async () => {
      const ui = await openWith(size)
      const at = ui.terminal.find("People")
      assert.ok(at)
      ui.press("g", "1")
      ui.terminal.click(at.x, at.y + 2)
      assert.equal(ui.app.state.focus, "results")
      assert.equal(opened(ui).focused, 0)
      assert.equal(opened(ui).zoom, null)
      ui.terminal.click(at.x, at.y + 2)
      assert.match(ui.screen(), /6 Report · People /)
      ui.terminal.wheel(at.x, at.y + 2, "down")
      assert.match(ui.screen(), /rows 4-/)
      ui.terminal.click(at.x, at.y + 2)
      ui.advance(doubleClickMs + 1)
      ui.terminal.click(at.x, at.y + 2)
      assert.notEqual(opened(ui).zoom, null)
      ui.terminal.click(at.x, at.y + 2)
      assert.equal(opened(ui).zoom, null)
      assert.equal(opened(ui).focused, 0)
    })
  })
}

test("r refreshes the block that is shown alone, which stays where it is scrolled", async () => {
  const ui = await openWith(sizes[0])
  await zoom(ui, "People")
  ui.press("4", "0", "j", "l")
  const connection = ui.services.connections.current
  connection?.pause()
  ui.advance(60_000)
  ui.press("r")
  await reach(ui)
  assert.match(ui.screen(), /6 Report · People \(running\) /)
  assert.match(ui.screen(), /refreshing 1 of 6/)
  assert.match(ui.screen(), /rows 41-58 of 1,000 · columns 2-/)
  connection?.resume()
  await ui.settle()
  assert.match(ui.screen(), /6 Report · People ─/)
  assert.match(ui.screen(), /block 2 of 6 · refreshed 12:01:00/)
  assert.match(ui.screen(), /rows 41-58 of 1,000 · columns 2-/)
  // Fewer rows than before: the last ones are in view.
  ui.services.shop.respond("select people", peopleOf(20))
  await press(ui, "r")
  assert.match(ui.screen(), /rows 3-20 of 20 · columns 2-/)
  ui.services.shop.respond("select people", { fields: peopleOf(0).fields, rows: [] })
  await press(ui, "r")
  assert.match(ui.screen(), /The query returned no rows/)
  assert.doesNotMatch(ui.screen(), /scroll/)
})

test("a block whose query failed says why, when it is shown alone too", async () => {
  const ui = await openWith(sizes[0])
  await zoom(ui, "Broken")
  assert.match(ui.screen(), /Failed: column "nope" does not exist/)
  // Nothing to scroll there.
  ui.press("j", "l", "G")
  assert.match(ui.screen(), /6 Report · Broken /)
  assert.doesNotMatch(ui.screen(), /scroll/)
  assert.match(ui.screen(), /n p blocks/)
  // The same when it fails while it is there.
  await press(ui, "z")
  await zoom(ui, "People")
  assert.match(ui.screen(), /scroll/)
  const message = "the disk is full"
  const failure = new PgError({ severity: "ERROR", code: "53100", message })
  ui.services.shop.failOn("select people", failure)
  await press(ui, "r")
  assert.match(ui.screen(), /6 Report · People /)
  assert.match(ui.screen(), /Failed: the disk is full/)
  assert.doesNotMatch(ui.screen(), /rows 1-/)
})

test("on a chart, h, j, k and l do nothing", async () => {
  const ui = await openWith(sizes[0])
  await zoom(ui, "Bars")
  const before = ui.screen()
  ui.press("h", "j", "k", "l", "$", "G")
  assert.equal(ui.screen(), before)
  ui.terminal.wheel(60, 10, "down")
  assert.equal(ui.screen(), before)
})

test("Enter opens the query of the block that is shown alone", async () => {
  const ui = await openWith(sizes[0])
  await zoom(ui, "Bars")
  await press(ui, "enter")
  assert.equal(ui.app.state.report.opened, null)
  assert.equal(ui.app.state.editor.vim.buffer.text, "select months")
  assert.equal(ui.app.state.focus, "sql")
})

test("Escape dismisses an error before it brings the blocks back", async () => {
  const ui = await openWith(sizes[0])
  await zoom(ui, "Bars")
  ui.press(":")
  ui.terminal.type("nope")
  await press(ui, "enter", "escape")
  assert.deepEqual(ui.app.state.notifications, [])
  assert.notEqual(opened(ui).zoom, null)
  ui.press("escape")
  assert.equal(opened(ui).zoom, null)
})

test("the keys that change the blocks do not work on one that is shown alone", async () => {
  const ui = await openWith(sizes[0])
  await zoom(ui, "Bars")
  await press(ui, "a", "e", "d", "d", "H", "J", ">", "<")
  assert.equal(ui.app.state.dialogs.length, 0)
  assert.deepEqual(opened(ui).written(), blocks)
  assert.equal(ui.services.config.reports.items[0], report)
})

test("in a report without blocks, there is nothing to show alone", async () => {
  const ui = await openWith(sizes[0], { ...report, blocks: [] })
  ui.press("z")
  assert.equal(opened(ui).zoom, null)
  assert.doesNotMatch(ui.screen(), /full screen/)
})

test("the connection that closes leaves the block shown alone, without its rows", async () => {
  const ui = await openWith(sizes[0])
  await zoom(ui, "People")
  await press(ui, "g", "1", "x")
  assert.match(ui.screen(), /6 Report · People /)
  assert.match(ui.screen(), /Not connected\. It runs once/)
  await press(ui, "enter")
  assert.match(ui.screen(), /rows 1-18 of 1,000/)
})

test("a table without room says so", async () => {
  const ui = await openWith([60, 16])
  await zoom(ui, "People")
  assert.match(ui.screen(), /rows 1-10 of 1,000/)
  assert.match(ui.screen(), /block 2 of 6/)
})

test("a frame of a block with 10,000 rows shown alone is within the budget", async () => {
  const types = ["line", "area", "bar", "stacked-bar", "table"] as const
  const used: Report = {
    ...report,
    blocks: types.map((type, index) =>
      blockOf(type, type, "select many", {
        x: "at",
        y: ["n"],
        series: type === "table" ? null : "kind",
        row: index + 1,
      }),
    ),
  }
  const ui = await openWith([160, 50], used)
  // More than are read, so that the border says it.
  const rows = Array.from({ length: rowLimit + 1 }, (_, row) => [
    `c${Math.floor(row / 5)}`,
    String((row * 7919) % 1000),
    `k${row % 5}`,
  ])
  const fields = [computedField("at", 25), computedField("n", 23), computedField("kind", 25)]
  ui.services.shop.respond("select many", { fields, rows })
  await press(ui, "r", "+")
  for (const type of types) {
    await zoom(ui, type)
    assert.match(ui.screen(), /first 10,000 rows · refreshed/)
    const times: number[] = []
    while (times.length < 21) {
      const start = performance.now()
      ui.app.redraw()
      ui.terminal.settle()
      times.push(performance.now() - start)
    }
    const time = times.sort((one, other) => one - other)[10] ?? Number.NaN
    // The budget of docs/spec.md, for the native executable. Node takes about as long.
    assert.ok(time <= timeLimit(8), `${type} takes ${time.toFixed(2)} ms`)
    ui.press("z")
  }
})
