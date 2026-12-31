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
import { panelSizesPath, parsePlaces } from "./panel-sizes.ts"

// Update the snapshots with: node --test --test-update-snapshots src/ui/panel-sizes/places.test.ts
const asText = { serializers: [(value: string) => value] }

process.env.TZ = "UTC"

const noRoom = "Too narrow to put SQL beside Results. Ctrl+w s hides the sidebar."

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
    press(ui, "9 9 ctrl+w <")
    assert.equal(places(ui), "26,0 118,0")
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
    assert.equal(
      saved(next),
      '{"sidebarColumns":null,"sqlRows":null,"sqlColumns":73,"main":"side-by-side","resultsFirst":true}\n',
    )
    press(next, "g 5")
    press(next, "ctrl+w K")
    press(next, "ctrl+w =")
    const last = await restart(next)
    assert.equal(places(last), "34,0 34,8")
    assert.equal(saved(last), '{"sidebarColumns":null,"sqlRows":null,"main":"stacked"}\n')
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

describe("at 80x24", () => {
  test("there is no room next to the sidebar: a message says so once, and hiding it is enough", async () => {
    const ui = await openRows(80, 24)
    const before = ui.screen()
    press(ui, "ctrl+w L")
    assert.ok(ui.screen().includes(noRoom), ui.screen())
    assert.deepEqual(messages(ui), [noRoom])
    press(ui, "escape")
    assert.equal(ui.screen(), before)
    press(ui, "ctrl+w s")
    assert.equal(places(ui), "0,0 40,0")
    assertWhole(ui)
    press(ui, "ctrl+w s")
    assert.equal(places(ui), "26,0 26,8")
    await ui.settle()
    assert.deepEqual(messages(ui), [])
  })

  test("they come back side by side with the room, as wide as they were", async () => {
    const ui = await openRows(160, 50)
    press(ui, "ctrl+w L")
    press(ui, "5 ctrl+w <")
    const before = ui.screen()
    ui.terminal.resize(80, 24)
    await ui.settle()
    assert.equal(places(ui), "26,0 26,8")
    assert.deepEqual(messages(ui), [noRoom])
    press(ui, "escape")
    // What is on the screen counts: these are heights, and the panel below.
    press(ui, "2 ctrl+w -")
    assert.equal(places(ui), "26,0 26,10")
    press(ui, "ctrl+k")
    assert.equal(focused(ui), "sql")
    press(ui, "ctrl+j")
    press(ui, "2 ctrl+w >")
    assert.equal(ui.terminal.find("╭─ 6 ")?.x, 26)
    press(ui, "ctrl+w =")
    ui.terminal.resize(160, 50)
    await ui.settle()
    press(ui, "5 ctrl+w <")
    ui.advance(60_000)
    assert.equal(ui.screen(), before)
    ui.terminal.resize(80, 24)
    await ui.settle()
    assert.deepEqual(messages(ui), [])
  })

  test("Results on the left are above when there is no room", async () => {
    const ui = await openRows(80, 24)
    press(ui, "ctrl+w H")
    assert.equal(places(ui), "26,13 26,0")
    press(ui, "escape")
    assert.equal(places(ui), "26,14 26,0")
    press(ui, "ctrl+j")
    assert.equal(focused(ui), "sql")
    assertWhole(ui)
  })

  test("the setting is told too, but not when the sidebar was left hidden", async () => {
    const ui = await open(80, 24, servicesWith("side-by-side"))
    assert.equal(places(ui), "26,0 26,8")
    assert.deepEqual(messages(ui), [noRoom])
    const hidden = await open(80, 24, servicesWith("side-by-side", '{"sidebarHidden":true}'))
    assert.equal(places(hidden), "0,0 40,0")
    assert.deepEqual(messages(hidden), [])
  })

  test("a zoomed panel and a report say nothing of the room", async () => {
    const ui = await openRows(80, 24, servicesWith("side-by-side", '{"sidebarHidden":true}'))
    ui.press("+")
    press(ui, "g 2")
    await ui.settle()
    assert.deepEqual(messages(ui), [])
    ui.press("+")
    await ui.settle()
    assert.deepEqual(messages(ui), [noRoom])
  })
})

test("from 86 columns they fit next to the sidebar, and without it on the smallest screen", async () => {
  for (const [columns, expected] of [
    [85, "26,0 26,8"],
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

test("a wrong value in the file counts as none", async () => {
  for (const text of [
    "",
    "[]",
    '{"main":"left","resultsFirst":"true","sqlColumns":"wide"}',
    '{"main":["side-by-side"],"resultsFirst":1,"sqlColumns":-4}',
  ]) {
    const none = { arrangement: null, resultsFirst: false, sqlColumns: null }
    assert.deepEqual(parsePlaces(text), none, text)
    const ui = await open(160, 50, servicesWith("stacked", text))
    assert.equal(places(ui), "34,0 34,8", text)
  }
  const ui = await open(
    160,
    50,
    servicesWith("stacked", '{"main":"side-by-side","sqlColumns":999}'),
  )
  assert.equal(places(ui), "34,0 126,0")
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
