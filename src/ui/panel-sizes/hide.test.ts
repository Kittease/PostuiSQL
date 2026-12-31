import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { openUiTest, type UiTest } from "../../../test/helpers/ui.ts"
import { createFakeServices, type FakeServices, sampleProfiles } from "../../core/fakes/index.ts"
import { ConnectionError, parsePanelLayout, writePanelLayout } from "../../core/index.ts"
import { focusPanel, openObject } from "../actions.ts"
import { planText, servicesWithPlan } from "../explain/testing.ts"
import { lastSessionPath } from "../last-session.ts"
import { panelIds } from "../panel-ids.ts"
import { openStart } from "../start.ts"
import type { PanelId } from "../state.ts"
import { chosenLayout } from "./arrangement.ts"
import { panelSizesPath, parseHiddenLists } from "./panel-sizes.ts"

const sizes = [
  [60, 16],
  [80, 24],
  [160, 50],
] as const

interface Options {
  readonly columns?: number
  readonly rows?: number
  readonly services?: FakeServices
}

/** The app with a layout in its file, or without a file. */
async function open(line: string | null, options: Options = {}): Promise<UiTest> {
  const { columns = 160, rows = 50, services = createFakeServices() } = options
  if (line !== null) {
    write(services, JSON.stringify({ layout: line }))
  }
  const ui = openUiTest({ columns, rows, services })
  await ui.settle()
  return ui
}

const write = (services: FakeServices, text: string) =>
  services.files.contents.set(panelSizesPath(services), text)
const saved = ({ services }: UiTest) =>
  services.files.contents.get(panelSizesPath(services))?.trim()
const focus = (ui: UiTest, panel: PanelId) => ui.update((state) => focusPanel(state, panel))
const focused = (ui: UiTest) => ui.app.state.focus
const line = (ui: UiTest) => writePanelLayout(chosenLayout(ui.app.state))
const messages = (ui: UiTest) => ui.app.state.notifications.map(({ message }) => message)
const hide = (ui: UiTest) => ui.press("ctrl+w", "c")
const toggle = (ui: UiTest) => ui.press("ctrl+w", "s")
const quiet = (ui: UiTest) =>
  ui.update((state) => {
    state.notifications = []
  })

/** The numbers of the panels on the screen. */
function onScreen(ui: UiTest): string {
  return [1, 2, 3, 4, 5, 6].filter((n) => ui.terminal.find(`╭─ ${n} `) !== null).join("")
}

async function command(ui: UiTest, text: string): Promise<void> {
  ui.press(":")
  ui.terminal.type(text)
  ui.press("enter")
  await ui.settle()
}

/** Closes the app and opens it again with the same files. */
async function restart(ui: UiTest): Promise<UiTest> {
  ui.app.detach()
  await ui.app.idle()
  const { columns, rows } = ui.terminal.frame.rect
  return open(null, { columns, rows, services: ui.services })
}

for (const [columns, rows] of sizes) {
  describe(`at ${columns}x${rows}`, () => {
    test("each panel leaves the screen with Ctrl+w c, and g1 to g6 put it back", async () => {
      for (const [index, id] of panelIds.entries()) {
        const ui = await open(null, { columns, rows })
        focus(ui, id)
        const before = ui.screen()
        hide(ui)
        quiet(ui)
        assert.equal(onScreen(ui), "123456".replace(String(index + 1), ""), id)
        assert.notEqual(focused(ui), id)
        ui.press("g", String(index + 1))
        assert.equal(focused(ui), id)
        assert.equal(ui.screen(), before)
      }
    })

    test("a hidden panel gives its room to its neighbours", async () => {
      const ui = await open(null, { columns, rows })
      focus(ui, "sql")
      hide(ui)
      quiet(ui)
      assert.equal(ui.terminal.find("╭─ 6 ")?.y, 0)
      focus(ui, "results")
      hide(ui)
      assert.deepEqual(messages(ui), [])
      assert.equal(onScreen(ui), "1234")
      assert.equal(ui.terminal.screen()[0]?.length, columns)
    })
  })
}

describe("the focus", () => {
  test("goes to the panel that had it before", async () => {
    const ui = await open(null)
    for (const id of ["results", "queries", "schema", "sql"] as const) {
      focus(ui, id)
    }
    const path = ["schema", "queries", "results", "profiles", "changes"].map((expected) => {
      hide(ui)
      return [focused(ui), expected]
    })
    for (const [actual, expected] of path) {
      assert.equal(actual, expected)
    }
  })

  test("is never on a hidden panel, and one is always shown, whatever the keys", async () => {
    // Always the same sequence: a failure can be run again.
    let seed = 7
    const next = (below: number) => {
      seed = (seed * 48271) % 2147483647
      return seed % below
    }
    const keys = ["ctrl+w c", "ctrl+w c", "ctrl+w c", "ctrl+w s", "+", "tab", "ctrl+h", "ctrl+j"]
    const ui = await open("2/5 | 6/(1 | 3/4)")
    for (let step = 0; step < 1500; step++) {
      const pick = next(keys.length + 4)
      if (step % 100 === 50) {
        await command(ui, "report sales-dashboard")
        assert.notEqual(ui.app.state.report.opened, null)
      } else if (step % 100 === 90) {
        await command(ui, "enew")
      }
      ui.press(...(keys[pick] ?? `g ${1 + next(6)}`).split(" "))
      quiet(ui)
      const shown = onScreen(ui)
      const number = String(panelIds.indexOf(focused(ui)) + 1)
      assert.ok(shown.includes(number), `${step}: ${line(ui)}, focus on ${number}\n${ui.screen()}`)
    }
  })
})

test("the last panel stays, and a message says why", async () => {
  for (const [index, id] of panelIds.entries()) {
    const ui = await open(String(index + 1), { columns: 80, rows: 24 })
    assert.equal(focused(ui), id)
    const before = ui.screen()
    hide(ui)
    assert.deepEqual(messages(ui), [
      "This is the only panel shown, so it stays. Show another one to hide it.",
    ])
    quiet(ui)
    assert.equal(ui.screen(), before)
    assert.equal(line(ui), String(index + 1))
  }
})

test("a message says how to show the panel again, the first time only", async () => {
  const ui = await open(null)
  focus(ui, "queries")
  hide(ui)
  assert.deepEqual(messages(ui), ["Panel 4 is hidden. g4 shows it again."])
  hide(ui)
  assert.equal(messages(ui).length, 1)
})

test("Ctrl+w c does nothing in a zoomed panel, and says so", async () => {
  const ui = await open(null)
  focus(ui, "sql")
  ui.press("+")
  hide(ui)
  assert.deepEqual(messages(ui), ["A zoomed panel has all the room. Leave the zoom to hide it."])
  ui.press("+")
  assert.equal(onScreen(ui), "123456")
})

describe("a panel comes back in its place with its size", () => {
  const sized = "6/(1/2:9/3/4 | 5):20"

  test("after a restart", async () => {
    const ui = await open(sized)
    focus(ui, "schema")
    const before = ui.screen()
    hide(ui)
    const next = await restart(ui)
    assert.equal(saved(next), '{"layout":"6/(1/-2:9/3/4 | 5):20"}')
    assert.equal(onScreen(next), "13456")
    next.press("g", "2")
    assert.equal(line(next), sized)
    assert.equal(next.screen(), before)
  })

  test("under the zoom, once it ends", async () => {
    const ui = await open(sized)
    focus(ui, "schema")
    const before = ui.screen()
    hide(ui)
    quiet(ui)
    ui.press("+", "g", "2")
    assert.equal(onScreen(ui), "2")
    ui.press("+")
    assert.equal(ui.screen(), before)
  })

  test("with a report open while SQL and Results are apart", async () => {
    const ui = await open("5:12/2 | 1/6:30")
    await command(ui, "report sales-dashboard")
    quiet(ui)
    const before = ui.screen()
    assert.equal(onScreen(ui), "126")
    hide(ui)
    quiet(ui)
    assert.equal(onScreen(ui), "12")
    // SQL is the one that the report replaces: its key goes to the report.
    ui.press("g", "5")
    assert.equal(focused(ui), "results")
    assert.equal(ui.screen(), before)
    assert.equal(line(ui), "5:12/2 | 1/6:30")
  })

  test("and SQL stays hidden through a report", async () => {
    const ui = await open("-5:12/2 | 6")
    await command(ui, "report sales-dashboard")
    ui.press("g", "5")
    await command(ui, "enew")
    assert.equal(line(ui), "-5:12/2 | 6")
  })
})

test("a report shows Results, and cannot be hidden when nothing else would be shown", async () => {
  const ui = await open("5", { columns: 80, rows: 24 })
  await command(ui, "report sales-dashboard")
  quiet(ui)
  assert.equal(onScreen(ui), "6")
  hide(ui)
  assert.deepEqual(messages(ui), [
    "This is the only panel shown, so it stays. Show another one to hide it.",
  ])
  assert.equal(onScreen(ui), "6")
})

describe("Results, while it is hidden", () => {
  const sql = "select id from orders"

  /** The app connected, on the SQL panel, with Results hidden. */
  async function openSql(services = createFakeServices()): Promise<UiTest> {
    const ui = await open("1/2/3/4 | 5", { services })
    ui.press("g", "g", "enter")
    await ui.settle()
    ui.update((state) => {
      openObject(state, { kind: "query", title: "scratch" }, sql)
      focusPanel(state, "sql")
    })
    assert.equal(onScreen(ui), "12345")
    return ui
  }

  test("is shown by Enter and :run, and the focus stays in SQL", async () => {
    for (const run of [(ui: UiTest) => ui.press("enter"), (ui: UiTest) => command(ui, "run")]) {
      const ui = await openSql()
      await run(ui)
      await ui.settle()
      assert.equal(ui.app.state.run.results.length, 1)
      assert.equal(focused(ui), "sql")
      assert.equal(onScreen(ui), "123456")
    }
  })

  test("is shown by a statement that fails", async () => {
    const ui = await openSql()
    ui.update((state) => openObject(state, { kind: "query", title: "wrong" }, "select * from nope"))
    ui.press("enter")
    await ui.settle()
    assert.notEqual(ui.app.state.run.failure, null)
    assert.equal(onScreen(ui), "123456")
  })

  test("stays hidden when nothing runs", async () => {
    const ui = await openSql()
    ui.update((state) => openObject(state, { kind: "query", title: "empty" }, ""))
    ui.press("enter")
    await command(ui, "explain")
    ui.update((state) => openObject(state, { kind: "query", title: "risky" }, "delete from orders"))
    ui.press("enter")
    await ui.settle()
    ui.press("n")
    await ui.settle()
    assert.equal(onScreen(ui), "12345")
  })

  test("is shown by :explain, and the focus stays in SQL", async () => {
    const ui = await openSql(servicesWithPlan(sql, planText({ type: "Seq Scan" })))
    await command(ui, "explain")
    assert.match(ui.screen(), /Seq Scan/)
    assert.equal(focused(ui), "sql")
    assert.equal(onScreen(ui), "123456")
  })

  test("is shown by opening a table", async () => {
    const ui = await openSql()
    ui.press("g", "2", "j", "enter")
    await ui.settle()
    assert.equal(ui.app.state.open?.kind, "table")
    assert.equal(focused(ui), "results")
    assert.equal(onScreen(ui), "123456")
  })

  test("is not shown by the table of the last session, which nobody asked for now", async () => {
    const services = createFakeServices()
    const session = {
      profile: { scope: "repo", name: "shop-local" },
      repository: services.config.directories.repo,
      table: { schema: "public", name: "orders" },
    }
    services.files.contents.set(lastSessionPath(services), JSON.stringify(session))
    const ui = await open("1/2/3/4 | 5", { services })
    ui.press("enter")
    await ui.settle()
    assert.equal(ui.app.state.open?.kind, "table")
    assert.notEqual(ui.app.state.grid, null)
    assert.equal(onScreen(ui), "12345")
  })
})

test("a connection that fails shows no list that the layout hides", async () => {
  const services = createFakeServices()
  write(services, '{"layout":"2/5 | 6"}')
  services.connections.failNext(new ConnectionError("unreachable", "The server is not there."))
  const ui = openUiTest({ columns: 160, rows: 50, services })
  const [profile] = sampleProfiles
  assert.ok(profile)
  ui.app.run(() => openStart(ui.app, { kind: "profile", profile }))
  await ui.settle()
  assert.equal(ui.app.state.profile, null)
  assert.equal(focused(ui), "schema")
  assert.equal(line(ui), "2/5 | 6")
})

describe("Ctrl+w s", () => {
  test("shows again the lists that it hid, wherever they are, and no other", async () => {
    const ui = await open("2:20/5 | 6/3")
    toggle(ui)
    assert.equal(onScreen(ui), "56")
    const next = await restart(ui)
    assert.equal(saved(next), '{"layout":"-2:20/5 | 6/-3","sidebar":[2,3]}')
    toggle(next)
    assert.equal(onScreen(next), "2356")
    assert.equal(line(next), "2:20/5 | 6/3")
    focus(next, "profiles")
    assert.equal(onScreen(next), "12356")
  })

  test("shows the four lists when it hid none", async () => {
    const ui = await open("5 | 6")
    toggle(ui)
    assert.equal(line(ui), "1/2/3/4 | 5 | 6")
  })

  test("keeps a list that Ctrl+w c hid out of those it shows", async () => {
    const ui = await open(null)
    focus(ui, "changes")
    hide(ui)
    toggle(ui)
    toggle(ui)
    assert.equal(onScreen(ui), "12456")
  })

  test("has the lists that it hid even after one was shown by itself", async () => {
    const ui = await open(null)
    toggle(ui)
    ui.press("g", "2")
    assert.equal(onScreen(ui), "256")
    const next = await restart(ui)
    assert.equal(saved(next), '{"layout":"-1/2/-3/-4 | 5/6","sidebar":[1,3,4]}')
    toggle(next)
    assert.equal(onScreen(next), "56")
    toggle(next)
    assert.equal(onScreen(next), "123456")
    assert.equal(saved(await restart(next)), "{}")
  })
})

test("the hidden lists of a file that is wrong count as none", () => {
  const layout = parsePanelLayout("-1/-2/3/-4 | 5/6")
  for (const [value, expected] of [
    ["[1,2]", [1, 2]],
    ["[4,1,1]", [1, 4]],
    // 3 is shown, and the others are no lists.
    ['[2,3,5,0,-1,1.5,"1",null]', [2]],
    ["[]", []],
    ["2", []],
    ['{"1":1}', []],
    ["null", []],
  ] as const) {
    assert.deepEqual(parseHiddenLists(`{"sidebar":${value}}`, layout), expected, value)
  }
  assert.deepEqual(parseHiddenLists("{", layout), [])
})

describe("the hint line", () => {
  /** What it says of hidden panels. */
  const hints = (ui: UiTest) =>
    (ui.terminal.screen().at(-1) ?? "")
      .split(" · ")
      .map((hint) => hint.trim())
      .filter((hint) => / (show|show panel|sidebar)$/.test(hint))
      .map((hint) => hint.replace(/ panel$/, ""))

  for (const [columns, rows] of sizes) {
    test(`has the keys that show what is hidden, at ${columns}x${rows}`, async () => {
      for (const [layout, expected] of [
        ["1/2/3/4 | 5/6", []],
        ["1/2/3/4 | -5/6", ["g5 show"]],
        ["-1/2/-3/4 | 5/6", ["g1 g3 show"]],
        ["2/5", ["g1 g3 g4 g6 show"]],
        ["5 | 6", ["Ctrl+w s sidebar"]],
        ["5", ["g6 show", "Ctrl+w s sidebar"]],
      ] as const) {
        const ui = await open(layout, { columns, rows })
        assert.deepEqual(hints(ui), expected, layout)
        assert.match(ui.screen(), /\? help *$/)
      }
    })
  }

  test("has them until the panel is shown, and not in a zoomed panel", async () => {
    const ui = await open(null)
    focus(ui, "queries")
    hide(ui)
    assert.deepEqual(hints(ui), ["g4 show"])
    ui.press("+")
    assert.deepEqual(hints(ui), [])
    ui.press("+", "g", "4")
    assert.equal(line(ui), "1/2/3/4 | 5/6")
    assert.deepEqual(hints(ui), [])
  })

  test("does not have the key of SQL while a report hides it", async () => {
    const ui = await open("1/2/-3/4 | -5/6")
    assert.deepEqual(hints(ui), ["g3 g5 show"])
    await command(ui, "report sales-dashboard")
    assert.deepEqual(hints(ui), ["g3 show"])
  })

  test("has the keys of the user", async () => {
    const services = createFakeServices()
    const { loadedSettings } = services.config
    const keys = [{ action: "panel.sql", context: null, keys: ["Z"], file: "config.toml" }]
    services.config.loadedSettings = { ...loadedSettings, value: { ...loadedSettings.value, keys } }
    const ui = await open("1/2/3/4 | -5/6", { services })
    assert.deepEqual(hints(ui), ["Z show"])
  })
})

test("the help has the keys that change the layout in a group of their own", async () => {
  for (const [columns, rows] of sizes) {
    const ui = await open(null, { columns, rows })
    ui.press("?", "/")
    ui.terminal.type("layout ctrl+w")
    assert.match(ui.screen(), /│ Layout +│/)
    assert.match(ui.screen(), /Ctrl\+w \+ +make the panel taller/)
    assert.doesNotMatch(ui.screen(), /Everywhere/)
  }
})

test("no description of the group Layout is cut at 80x24", async () => {
  const ui = await open(null, { columns: 80, rows: 24 })
  ui.press("?", "/")
  ui.terminal.type("layout")
  ui.press("enter")
  const seen = ui.screen()
  ui.press("G")
  for (const { group, description } of ui.app.keymap.actions()) {
    assert.ok(group === undefined || `${seen}\n${ui.screen()}`.includes(description), description)
  }
})

test("the help lists the key", async () => {
  const ui = await open(null)
  ui.press("?", "/")
  ui.terminal.type("hide the panel")
  assert.match(ui.screen(), /Ctrl\+w c +hide the panel/)
})
