import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { describe, test } from "node:test"
import { openUiTest, type UiTest } from "../../../test/helpers/ui.ts"
import { computedField, createFakeServices, type FakeServices } from "../../core/fakes/index.ts"
import { defaultSettings, type MainArrangement } from "../../core/index.ts"
import { focusPanel, notify, openObject, showTab } from "../actions.ts"
import { openSample } from "../demo.ts"
import { servicesWithPlan } from "../explain/testing.ts"
import type { PanelId } from "../state.ts"
import { panelSizesPath } from "./panel-sizes.ts"

// Update the snapshots with: node --test --test-update-snapshots src/ui/panel-sizes/places.test.ts
const asText = { serializers: [(value: string) => value] }

process.env.TZ = "UTC"

const noRoom = "No room for every panel: g1 to g6 show the others."

async function open(
  columns: number,
  rows: number,
  services: FakeServices = createFakeServices(),
): Promise<UiTest> {
  const ui = openUiTest({ columns, rows, services })
  await ui.settle()
  return ui
}

/** The app on the rows of a table, with the focus on them. */
async function openRows(columns: number, rows: number, services?: FakeServices): Promise<UiTest> {
  const ui = await open(columns, rows, services)
  ui.app.run(() => openSample(ui.app))
  await ui.settle()
  return ui
}

/** Services whose `config.toml` has that arrangement, and whose file of the panels has that text. */
function servicesWith(main: MainArrangement, file?: string): FakeServices {
  const services = createFakeServices()
  const { ui, theme, keys, editor, grid } = defaultSettings
  services.config.loadedSettings = {
    value: { ui, theme, keys, editor, grid, layout: { main } },
    problems: [],
  }
  if (file !== undefined) {
    services.files.contents.set(panelSizesPath(services), file)
  }
  return services
}

/** Closes the app and opens it again with the same files, and maybe on another screen. */
async function restart(ui: UiTest, columns = 160, rows = 50): Promise<UiTest> {
  ui.app.detach()
  await ui.app.idle()
  return open(columns, rows, ui.services)
}

/** Presses the keys of a sequence, such as `ctrl+w 1 0 >`. */
const press = (ui: UiTest, keys: string) => ui.press(...keys.split(" "))
const focus = (ui: UiTest, panel: PanelId) => ui.update((state) => focusPanel(state, panel))
const focused = (ui: UiTest) => ui.app.state.focus
const messages = (ui: UiTest) => ui.app.state.notifications.map(({ message }) => message)
const saved = (ui: UiTest) => ui.services.files.contents.get(panelSizesPath(ui.services))

async function command(ui: UiTest, line: string): Promise<void> {
  ui.press(":")
  ui.terminal.type(line)
  ui.press("enter")
  await ui.settle()
}

const titles = ["1 Profiles", "2 Schema", "3 Changes", "4 Queries", "5 ", "6 "] as const

/** The numbers of the panels on the screen. */
const shown = (ui: UiTest) =>
  titles
    .filter((title) => ui.terminal.find(`╭─ ${title}`) !== null)
    .map((title) => title.slice(0, 1))
    .join("")

/** Where the top left corners of SQL and Results are, as `34,0 97,0`. */
function places(ui: UiTest): string {
  const corners = ["╭─ 5 ", "╭─ 6 "].map((title) => ui.terminal.find(title))
  return corners.map((at) => (at === null ? "none" : `${at.x},${at.y}`)).join(" ")
}

/** Checks that the borders of the panels on the first and the last row fill the screen. */
function assertWhole(ui: UiTest): void {
  const lines = ui.terminal.screen()
  const { columns, rows } = ui.terminal.frame.rect
  for (const [row, border] of [
    [0, /^(╭[^╭╮]*╮)+$/],
    [rows - 3, /^(╰[^╰╯]*╯)+$/],
  ] as const) {
    const line = lines[row] ?? ""
    assert.match(line, border)
    assert.equal(line.length, columns)
  }
}

describe("at 160x50", () => {
  test("Ctrl+w H, L, K and J put the focused panel on that side", async () => {
    for (const [panel, keys, expected] of [
      ["sql", "ctrl+w H", "34,0 97,0"],
      ["sql", "ctrl+w L", "97,0 34,0"],
      ["sql", "ctrl+w K", "34,0 34,8"],
      ["sql", "ctrl+w J", "34,40 34,0"],
      ["results", "ctrl+w H", "97,0 34,0"],
      ["results", "ctrl+w L", "34,0 97,0"],
      ["results", "ctrl+w K", "34,40 34,0"],
      ["results", "ctrl+w J", "34,0 34,8"],
    ] as const) {
      const ui = await openRows(160, 50)
      focus(ui, panel)
      press(ui, keys)
      assert.equal(places(ui), expected, `${keys} in ${panel}`)
      assert.equal(focused(ui), panel)
      assertWhole(ui)
    }
  })

  test("side by side and back to stacked is the same screen as before", async () => {
    const ui = await openRows(160, 50)
    const before = ui.screen()
    press(ui, "ctrl+w L")
    assert.notEqual(ui.screen(), before)
    press(ui, "ctrl+w J")
    assert.equal(ui.screen(), before)
  })

  test("without the sidebar, there are only SQL and Results", async () => {
    const ui = await openRows(160, 50)
    press(ui, "ctrl+w L")
    press(ui, "ctrl+w s")
    assert.equal(places(ui), "0,0 80,0")
    assertWhole(ui)
    press(ui, "ctrl+w s")
    assert.equal(places(ui), "34,0 97,0")
  })

  test("the border moves by the same with a count before or after Ctrl+w", async () => {
    for (const hidden of [false, true]) {
      const [start, side] = hidden ? [80, 0] : [97, 34]
      for (const keys of ["1 0 ctrl+w", "ctrl+w 1 0"]) {
        const ui = await openRows(160, 50)
        press(ui, "ctrl+w L")
        if (hidden) {
          press(ui, "ctrl+w s")
        }
        for (const [panel, last, by] of [
          ["results", ">", -10],
          ["results", "<", 0],
          ["results", "+", -10],
          ["results", "-", 0],
          ["sql", ">", 10],
          ["sql", "<", 0],
          ["sql", "+", 10],
          ["sql", "-", 0],
        ] as const) {
          focus(ui, panel)
          press(ui, `${keys} ${last}`)
          assert.equal(places(ui), `${side},0 ${start + by},0`, `${keys} ${last} in ${panel}`)
        }
        assert.deepEqual(messages(ui), [])
      }
    }
  })

  test("the panel gets wider on the right too, when it is there", async () => {
    const ui = await openRows(160, 50)
    press(ui, "ctrl+w H")
    press(ui, "5 ctrl+w >")
    assert.equal(places(ui), "102,0 34,0")
    focus(ui, "sql")
    press(ui, "5 ctrl+w >")
    assert.equal(places(ui), "97,0 34,0")
  })

  test("SQL keeps 26 columns, Results 34, and the sidebar leaves room for both", async () => {
    const ui = await openRows(160, 50)
    press(ui, "ctrl+w L")
    press(ui, "9 9 ctrl+w >")
    assert.equal(places(ui), "34,0 60,0")
    press(ui, "9 9 ctrl+w <")
    assert.equal(places(ui), "34,0 126,0")
    focus(ui, "schema")
    press(ui, "9 9 ctrl+w >")
    assert.equal(places(ui), "100,0 126,0")
    assertWhole(ui)
    // Only the border next to the sidebar moves.
    press(ui, "9 9 ctrl+w <")
    assert.equal(places(ui), "26,0 126,0")
  })

  test("a sidebar that was wider gives room to both, and gets it back", async () => {
    const ui = await openRows(160, 50)
    press(ui, "9 9 ctrl+w <")
    assert.equal(places(ui), "126,0 126,8")
    press(ui, "ctrl+w L")
    assert.equal(places(ui), "100,0 126,0")
    press(ui, "ctrl+w J")
    assert.equal(places(ui), "126,0 126,8")
  })

  test("Ctrl+w = resets the widths and leaves the places", async () => {
    const ui = await openRows(160, 50)
    press(ui, "ctrl+w H")
    press(ui, "7 ctrl+w >")
    press(ui, "ctrl+w =")
    assert.equal(places(ui), "97,0 34,0")
  })

  test("Ctrl+h and Ctrl+l go along the panels as they are on the screen", async () => {
    const ui = await openRows(160, 50)
    focus(ui, "changes")
    focus(ui, "results")
    press(ui, "ctrl+w L")
    const path = (keys: readonly string[]) =>
      keys.map((key) => {
        press(ui, key)
        return focused(ui)
      })
    assert.deepEqual(path(["ctrl+h", "ctrl+h", "ctrl+h", "ctrl+l", "ctrl+l", "ctrl+l"]), [
      "sql",
      "changes",
      "changes",
      "sql",
      "results",
      "results",
    ])
    assert.deepEqual(path(["ctrl+j", "ctrl+k", "ctrl+w h", "ctrl+w j", "ctrl+w l"]), [
      "results",
      "results",
      "sql",
      "sql",
      "results",
    ])
    assert.deepEqual(path(["2 ctrl+h", "ctrl+k", "2 ctrl+l"]), ["changes", "schema", "results"])
    // The other way round.
    press(ui, "ctrl+w H")
    assert.deepEqual(path(["ctrl+l", "ctrl+h", "ctrl+h"]), ["sql", "results", "schema"])
    // One above the other.
    press(ui, "g 6")
    press(ui, "ctrl+w K")
    assert.deepEqual(path(["ctrl+j", "ctrl+j", "ctrl+k"]), ["sql", "sql", "results"])
    assert.deepEqual(path(["ctrl+h", "ctrl+l"]), ["schema", "results"])
  })

  test("Ctrl+h stays in the main pane without the sidebar, and the numbers do not change", async () => {
    const ui = await openRows(160, 50)
    press(ui, "ctrl+w H")
    press(ui, "ctrl+w s")
    for (const [keys, expected] of [
      ["ctrl+h", "results"],
      ["ctrl+l", "sql"],
      ["ctrl+h", "results"],
      ["g 5", "sql"],
      ["g 6", "results"],
      ["tab", "sql"],
      ["tab", "results"],
    ] as const) {
      press(ui, keys)
      assert.equal(focused(ui), expected, keys)
    }
    assert.equal(places(ui), "80,0 0,0")
  })

  test("a click goes to the panel under the pointer", async () => {
    const ui = await openRows(160, 50)
    press(ui, "ctrl+w L")
    ui.terminal.click(40, 30)
    assert.equal(focused(ui), "sql")
    ui.terminal.click(130, 3)
    assert.equal(focused(ui), "results")
    assert.equal(ui.app.state.grid?.row, 1)
  })

  test("the places and the width are there the next time", async () => {
    const ui = await openRows(160, 50)
    press(ui, "ctrl+w H")
    press(ui, "ctrl+w 1 0 <")
    const next = await restart(ui)
    assert.equal(places(next), "87,0 34,0")
    assert.equal(saved(next), '{"layout":"(1/2/3/4):34 | 6 | 5:73"}\n')
    press(next, "g 5")
    press(next, "ctrl+w K")
    press(next, "ctrl+w =")
    const last = await restart(next)
    assert.equal(places(last), "34,0 34,8")
    assert.equal(saved(last), "{}\n")
  })

  test("the zoom keeps the places", async () => {
    const ui = await openRows(160, 50)
    press(ui, "ctrl+w L")
    const before = ui.screen()
    ui.press("+")
    assert.equal(places(ui), "none 0,0")
    ui.press("+")
    assert.equal(ui.screen(), before)
  })

  test("the rows are drawn side by side", async (t) => {
    const ui = await openRows(160, 50)
    press(ui, "ctrl+w L")
    t.assert.snapshot(ui.screen(), asText)
  })

  test("a chart is drawn side by side", async (t) => {
    const sql = "select month, revenue from sales"
    const text = `-- @chart bar x=month y=revenue\n${sql};`
    const services = createFakeServices()
    services.shop.respond(sql, {
      fields: [computedField("month", 25), computedField("revenue", 1700)],
      rows: ["Jan", "Feb", "Mar", "Apr", "May", "Jun"].map((month, index) => [
        month,
        String((index + 2) * 150),
      ]),
    })
    const ui = await openRows(160, 50, services)
    press(ui, "ctrl+w L")
    ui.update((state) => openObject(state, { kind: "query", title: "sales" }, text))
    await command(ui, "run")
    ui.update((state) => showTab(state, "chart"))
    await ui.settle()
    t.assert.snapshot(ui.screen(), asText)
  })

  test("a plan is drawn side by side", async (t) => {
    const sql = "select o.id from orders o join customers c on c.id = o.customer_id"
    const plan = new URL("../../../test/fixtures/explain/hash-join.json", import.meta.url)
    const ui = await openRows(160, 50, servicesWithPlan(sql, readFileSync(plan, "utf8")))
    press(ui, "ctrl+w L")
    ui.update((state) => openObject(state, { kind: "query", title: "scratch" }, sql))
    await command(ui, "explain analyze")
    t.assert.snapshot(ui.screen(), asText)
  })

  test("a report has the whole main pane, and SQL and Results are then side by side", async (t) => {
    const ui = await openRows(160, 50)
    press(ui, "ctrl+w L")
    const before = places(ui)
    await command(ui, "report sales-dashboard")
    assert.equal(places(ui), "none 34,0")
    t.assert.snapshot(ui.screen(), asText)
    press(ui, "ctrl+w H")
    assert.deepEqual(messages(ui), ["A report hides SQL and Results. Close it to place them."])
    ui.press("escape", "escape")
    await ui.settle()
    assert.equal(places(ui), before)
  })
})

describe("at 80x24, where the lists, SQL and Results do not fit side by side", () => {
  test("the lists leave, a message says so once, and Ctrl+w s brings them or hides them", async () => {
    const ui = await openRows(80, 24)
    press(ui, "ctrl+w L")
    await ui.settle()
    assert.ok(ui.screen().includes(noRoom), ui.screen())
    assert.deepEqual(messages(ui), [noRoom])
    assert.equal(places(ui), "0,0 40,0")
    press(ui, "escape")
    assertWhole(ui)
    for (const [keys, panels, expected] of [
      ["ctrl+w s", "12346", "none 26,0"],
      ["ctrl+w s", "56", "0,0 40,0"],
      ["ctrl+w s", "12346", "none 26,0"],
      ["g 5", "56", "0,0 40,0"],
    ] as const) {
      press(ui, keys)
      assert.deepEqual([shown(ui), places(ui)], [panels, expected], keys)
      assertWhole(ui)
    }
    await ui.settle()
    assert.deepEqual(messages(ui), [])
  })

  test("every key that goes to a panel brings it back in place of another one", async () => {
    const ui = await openRows(80, 24)
    press(ui, "ctrl+w L")
    await ui.settle()
    press(ui, "escape")
    for (const [keys, panel, panels] of [
      ["g 2", "schema", "12346"],
      ["ctrl+j", "changes", "12346"],
      ["ctrl+l", "sql", "12345"],
      ["ctrl+l", "results", "56"],
      ["2 ctrl+h", "changes", "12346"],
      ["tab", "queries", "12346"],
      ["tab", "sql", "12345"],
      ["shift+tab", "queries", "12345"],
      ["2 tab", "results", "12346"],
    ] as const) {
      press(ui, keys)
      assert.deepEqual([focused(ui), shown(ui)], [panel, panels], keys)
      assertWhole(ui)
    }
    // The same screen in the end, whatever was on it meanwhile.
    press(ui, "g 5")
    press(ui, "g 6")
    assert.equal(places(ui), "0,0 40,0")
  })

  test("they come back with the room, as wide as they were", async () => {
    const ui = await openRows(160, 50)
    press(ui, "ctrl+w L")
    press(ui, "5 ctrl+w <")
    const before = ui.screen()
    ui.terminal.resize(80, 24)
    await ui.settle()
    assert.deepEqual([shown(ui), messages(ui)], ["12346", [noRoom]])
    press(ui, "escape")
    ui.terminal.resize(160, 50)
    await ui.settle()
    ui.advance(60_000)
    assert.equal(ui.screen(), before)
    ui.terminal.resize(80, 24)
    await ui.settle()
    assert.deepEqual(messages(ui), [])
    ui.app.detach()
    await ui.app.idle()
    assert.equal(saved(ui), '{"layout":"(1/2/3/4):34 | 5:68 | 6"}\n')
  })

  test("the keys move the borders on the screen, and leave the size of what is not there", async () => {
    const ui = await openRows(80, 24, servicesWith("stacked", '{"layout":"(1/2/3/4):30 | 5 | 6"}'))
    await ui.settle()
    press(ui, "escape")
    assert.equal(places(ui), "none 30,0")
    press(ui, "g 5")
    press(ui, "g 6")
    press(ui, "6 ctrl+w <")
    assert.equal(places(ui), "0,0 46,0")
    press(ui, "9 9 ctrl+w >")
    assert.equal(places(ui), "0,0 26,0")
    assert.deepEqual(messages(ui), [])
    ui.terminal.resize(160, 50)
    await ui.settle()
    assert.equal(places(ui), "30,0 56,0")
  })

  test("running or explaining brings the results back, and the focus stays", async () => {
    for (const line of ["run", "explain"]) {
      const sql = "select 1"
      const plan = new URL("../../../test/fixtures/explain/hash-join.json", import.meta.url)
      const services = servicesWithPlan(sql, readFileSync(plan, "utf8"))
      services.shop.respond(sql, { fields: [computedField("n", 23)], rows: [["1"]] })
      const ui = await openRows(80, 24, services)
      ui.update((state) => openObject(state, { kind: "query", title: "scratch" }, sql))
      press(ui, "ctrl+w L")
      press(ui, "g 2")
      press(ui, "g 5")
      assert.equal(shown(ui), "12345")
      await command(ui, line)
      assert.deepEqual([focused(ui), shown(ui)], ["sql", "56"], line)
    }
  })

  test("hiding a panel gives its room to one that had left", async () => {
    const ui = await openRows(80, 24, servicesWith("stacked", '{"layout":"1/2/3/4 | 5 | 6"}'))
    press(ui, "escape")
    assert.equal(shown(ui), "12346")
    press(ui, "ctrl+w c")
    assert.equal(shown(ui), "12345")
    press(ui, "g 5")
    press(ui, "g 6")
    assert.equal(shown(ui), "56")
  })

  test("the setting is told too, but not when the sidebar was left hidden", async () => {
    const ui = await open(80, 24, servicesWith("side-by-side"))
    assert.equal(places(ui), "none 26,0")
    assert.deepEqual(messages(ui), [noRoom])
    const hidden = await open(80, 24, servicesWith("side-by-side", '{"layout":"5 | 6"}'))
    assert.equal(places(hidden), "0,0 40,0")
    assert.deepEqual(messages(hidden), [])
  })

  test("a zoomed panel says nothing of the room", async () => {
    const ui = await openRows(80, 24, servicesWith("side-by-side", '{"layout":"5 | 6"}'))
    ui.press("+")
    press(ui, "g 2")
    await ui.settle()
    assert.deepEqual(messages(ui), [])
    ui.press("+")
    await ui.settle()
    assert.deepEqual(messages(ui), [noRoom])
  })

  test("the message has the keys of the user", async () => {
    const services = servicesWith("side-by-side")
    const { value } = services.config.loadedSettings
    const override = { context: null, file: "config.toml" }
    const keys = [
      { ...override, action: "panel.profiles", keys: ["f1"] },
      { ...override, action: "panel.results", keys: ["f6"] },
    ]
    services.config.loadedSettings = { value: { ...value, keys }, problems: [] }
    assert.deepEqual(messages(await open(80, 24, services)), [
      "No room for every panel: F1 to F6 show the others.",
    ])
  })
})

test("a long message can take the room of a panel until it leaves, and nothing tells it", async () => {
  const services = servicesWith("stacked", '{"layout":"1/2/3/4/5/6"}')
  const ui = await openRows(80, 28, services)
  assert.equal(shown(ui), "123456")
  ui.update((state) => notify(state, "A sentence that is long. ".repeat(12), "error"))
  await ui.settle()
  assert.equal(shown(ui), "12346")
  assert.equal(messages(ui).length, 1)
  press(ui, "escape")
  assert.equal(shown(ui), "123456")
})

test("from 86 columns they fit next to the sidebar, and without it on the smallest screen", async () => {
  for (const [columns, expected] of [
    [85, "0,0 42,0"],
    [86, "26,0 52,0"],
    [96, "30,0 62,0"],
    [120, "34,0 77,0"],
  ] as const) {
    const ui = await openRows(columns, 24)
    press(ui, "ctrl+w L")
    press(ui, "escape")
    assert.equal(places(ui), expected, `${columns}`)
    assertWhole(ui)
  }
  const ui = await openRows(60, 16)
  press(ui, "ctrl+w s")
  press(ui, "ctrl+w L")
  assert.equal(places(ui), "0,0 26,0")
  for (const tab of ["structure", "chart", "explain", "relations", "results"] as const) {
    ui.update((state) => showTab(state, tab))
    assertWhole(ui)
  }
  ui.update((state) => notify(state, "A sentence that is long. ".repeat(8), "error"))
  assert.equal(places(ui), "0,0 26,0")
})

test("in the sidebar, the keys do nothing and say why", async () => {
  const ui = await openRows(160, 50)
  focus(ui, "schema")
  const before = ui.terminal.screen().slice(0, 48)
  for (const key of ["H", "L", "K", "J"]) {
    press(ui, `ctrl+w ${key}`)
  }
  assert.deepEqual(ui.terminal.screen().slice(0, 48), before)
  assert.deepEqual(messages(ui), [
    "The sidebar stays on the left. Go to SQL or Results to place them.",
  ])
})

test("a zoomed panel keeps all the room, and a message says why", async () => {
  const ui = await openRows(160, 50)
  ui.press("+")
  press(ui, "ctrl+w L")
  await command(ui, "layout side-by-side")
  assert.deepEqual(messages(ui), [
    "A zoomed panel has all the room. Leave the zoom to place SQL and Results.",
  ])
  ui.press("+")
  assert.equal(places(ui), "34,0 34,8")
})

test(":layout places them in their order, from any panel", async () => {
  const ui = await openRows(160, 50)
  focus(ui, "schema")
  await command(ui, "layout side-by-side")
  assert.equal(places(ui), "34,0 97,0")
  focus(ui, "results")
  press(ui, "ctrl+w K")
  await command(ui, "layout side-by-side")
  assert.equal(places(ui), "97,0 34,0")
  await command(ui, "layout stacked")
  assert.equal(places(ui), "34,40 34,0")
  assert.deepEqual(messages(ui), [])
  await command(ui, "layout left")
  assert.deepEqual(messages(ui), [
    'There is no layout "left". Type :layout stacked or :layout side-by-side.',
  ])
})

describe("layout.main", () => {
  test("is where they start, until the user places them", async () => {
    const services = servicesWith("side-by-side")
    const ui = await open(160, 50, services)
    assert.equal(places(ui), "34,0 97,0")
    press(ui, "g 6")
    press(ui, "ctrl+w J")
    const next = await restart(ui)
    assert.equal(places(next), "34,0 34,8")
  })

  test("is not written in the file, nor what :set makes of it", async () => {
    const ui = await open(160, 50, servicesWith("side-by-side"))
    await command(ui, "set layout.main stacked")
    assert.equal(places(ui), "34,0 34,8")
    assert.equal(places(await restart(ui)), "34,0 97,0")
    assert.equal(saved(ui), undefined)
  })

  test("wins over the keys with :set, until the app closes or a key is pressed", async () => {
    const ui = await open(160, 50)
    press(ui, "g 6")
    press(ui, "ctrl+w L")
    await command(ui, "set layout.main stacked")
    assert.equal(places(ui), "34,0 34,8")
    const next = await restart(ui)
    assert.equal(places(next), "34,0 97,0")
    await command(next, "set layout.main stacked")
    press(next, "g 5")
    press(next, "ctrl+w H")
    assert.equal(places(next), "34,0 97,0")
  })
})

describe("a layout written by hand in the file", () => {
  const openLine = (line: string, columns = 160, rows = 50) =>
    openRows(columns, rows, servicesWith("stacked", JSON.stringify({ layout: line })))

  test("places the panels, and the keys move any of their borders", async () => {
    const ui = await openLine("2/5 | 6")
    assert.deepEqual([places(ui), shown(ui)], ["0,24 80,0", "256"])
    focus(ui, "sql")
    for (const [keys, expected] of [
      ["1 0 ctrl+w +", "0,14 80,0"],
      ["ctrl+w 1 0 >", "0,14 90,0"],
      ["g 2", "0,14 90,0"],
      ["4 ctrl+w +", "0,18 90,0"],
      ["5 ctrl+w <", "0,18 85,0"],
      ["g 6", "0,18 85,0"],
      // Nothing is above or below: it gets wider.
      ["5 ctrl+w +", "0,18 80,0"],
    ] as const) {
      press(ui, keys)
      assert.equal(places(ui), expected, keys)
      assertWhole(ui)
    }
    const next = await restart(ui)
    assert.equal(saved(next), '{"layout":"(2:18/5):80 | 6"}\n')
    assert.equal(places(next), "0,18 80,0")
    press(next, "ctrl+w =")
    assert.equal(places(next), "0,24 80,0")
    assert.equal(saved(await restart(next)), '{"layout":"2/5 | 6"}\n')
  })

  test("never leaves the focus on a hidden panel, and shows the one that gets it", async () => {
    const ui = await open(86, 24, servicesWith("stacked", '{"layout":"2/5 | 6"}'))
    assert.equal(focused(ui), "results")
    press(ui, "g 4")
    assert.equal(focused(ui), "queries")
    assert.equal(shown(ui), "2456")
    const alone = await open(80, 24, servicesWith("stacked", '{"layout":"5"}'))
    assert.equal(focused(alone), "sql")
    assert.equal(places(alone), "0,0 none")
    press(alone, "ctrl+w +")
    assert.deepEqual(messages(alone), [
      "The sidebar is hidden, so no width can change. Ctrl+w s shows it again.",
    ])
    press(alone, "ctrl+w L")
    assert.equal(
      messages(alone).at(-1),
      "SQL or Results is hidden. Show it with g5 or g6 to place them.",
    )
    press(alone, "g 6")
    assert.equal(places(alone), "0,0 0,8")
  })

  test("says that a panel without a neighbour has no width to change", async () => {
    const ui = await openLine("6/(1/2/3/4 | 5)")
    press(ui, "g 6")
    press(ui, "ctrl+w >")
    assert.deepEqual(messages(ui), [
      "No panel is on the left or the right of this one, so its width cannot change.",
    ])
    press(ui, "ctrl+w -")
    assert.equal(places(ui), "34,23 0,0")
  })

  test("that has no room shows the panels used last, says so once and comes back", async () => {
    for (const [line, medium, small] of [
      ["1/2/3/4/5/6", "12346", "126"],
      ["1 | 2 | 3 | 4 | 5 | 6", "16", "16"],
      ["2 | 1/3/4 | 5/6", "13456", "13456"],
    ] as const) {
      for (const [columns, rows, expected] of [
        [80, 24, medium],
        [60, 16, small],
      ] as const) {
        const ui = await openLine(line, columns, rows)
        assert.equal(shown(ui), expected, `${line} at ${columns}x${rows}`)
        assert.deepEqual(messages(ui), [noRoom])
        press(ui, "escape")
        ui.terminal.resize(200, 50)
        await ui.settle()
        assert.equal(shown(ui), "123456", line)
        assert.equal(saved(await restart(ui)), JSON.stringify({ layout: line }))
      }
    }
  })

  test("a report takes the place of the results, and the SQL gives its room", async () => {
    const ui = await openLine("2/5 | 6")
    await command(ui, "report sales-dashboard")
    assert.equal(places(ui), "none 34,0")
    assert.equal(shown(ui), "26")
    assertWhole(ui)
    ui.press("escape", "escape")
    assert.equal(places(ui), "0,24 80,0")
  })
})

test("the help lists the keys and the command", async () => {
  const ui = await open(160, 50)
  ui.press("?", "/")
  ui.terminal.type("the other")
  assert.match(ui.screen(), /Ctrl\+w H +put SQL or Results on the left of the other/)
  ui.press("escape", "/")
  ui.terminal.type(":layout")
  assert.match(ui.screen(), /:layout <name> +place SQL and Results stacked or side-by-side/)
})
