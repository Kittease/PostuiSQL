import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { fakeConsole } from "../../../test/helpers/fake-console.ts"
import { openUiTest, type UiTest } from "../../../test/helpers/ui.ts"
import { createFakeServices, type FakeServices } from "../../core/fakes/index.ts"
import { writePanelLayout } from "../../core/index.ts"
import { focusPanel, notify } from "../actions.ts"
import type { PanelId } from "../state.ts"
import { openWindowsConsole } from "../windows-console.ts"
import { panelSizesPath, parsePanelsFile } from "./panel-sizes.ts"

/** The width of the sidebar and the height of the SQL panel, as they are on the screen. */
function shown(ui: UiTest): string {
  const results = ui.terminal.find("╭─ 6 ")
  assert.ok(results, ui.screen())
  return `${results.x}x${results.y}`
}

function focus(ui: UiTest, panel: PanelId): void {
  ui.update((state) => focusPanel(state, panel))
}

/** Presses the keys of a sequence, such as `5 ctrl+w +`, then tells the sizes. */
function after(ui: UiTest, keys: string): string {
  ui.press(...keys.split(" "))
  return shown(ui)
}

/** Opens the app, and waits for the sizes of its file. */
async function open(columns: number, rows: number, services = createFakeServices()) {
  const ui = openUiTest({ columns, rows, services })
  await ui.settle()
  return ui
}

/** Closes the app and opens it again with the same files. */
async function restart(ui: UiTest, columns: number, rows: number): Promise<UiTest> {
  ui.app.detach()
  await ui.app.idle()
  return open(columns, rows, ui.services)
}

const saved = (services: FakeServices) => services.files.contents.get(panelSizesPath(services))
const messages = (ui: UiTest) => ui.app.state.notifications.map(({ message }) => message)

for (const { columns, rows, sidebar, widest, tallest } of [
  { columns: 80, rows: 24, sidebar: 26, widest: 46, tallest: 15 },
  { columns: 160, rows: 50, sidebar: 34, widest: 126, tallest: 41 },
]) {
  describe(`at ${columns}x${rows}`, () => {
    test("Ctrl+w + and Ctrl+w - change the height of SQL and Results", async () => {
      const ui = await open(columns, rows)
      assert.equal(shown(ui), `${sidebar}x8`)
      focus(ui, "sql")
      assert.equal(after(ui, "ctrl+w +"), `${sidebar}x9`)
      assert.equal(after(ui, "4 ctrl+w +"), `${sidebar}x13`)
      assert.equal(after(ui, "2 ctrl+w -"), `${sidebar}x11`)
      focus(ui, "results")
      assert.equal(after(ui, "3 ctrl+w +"), `${sidebar}x8`)
      assert.equal(after(ui, "ctrl+w -"), `${sidebar}x9`)
    })

    test("Ctrl+w > and Ctrl+w < change the width of the panel, on both sides", async () => {
      const ui = await open(columns, rows)
      focus(ui, "schema")
      assert.equal(after(ui, "1 0 ctrl+w >"), `${sidebar + 10}x8`)
      assert.equal(after(ui, "ctrl+w <"), `${sidebar + 9}x8`)
      for (const panel of ["sql", "results"] as const) {
        focus(ui, panel)
        assert.equal(after(ui, "2 ctrl+w >"), `${sidebar + 7}x8`, panel)
        assert.equal(after(ui, "2 ctrl+w <"), `${sidebar + 9}x8`, panel)
      }
    })

    test("a panel stops at its limits, and comes back at once", async () => {
      const ui = await open(columns, rows)
      focus(ui, "sql")
      assert.equal(after(ui, "9 9 9 ctrl+w +"), `${sidebar}x${tallest}`)
      assert.equal(after(ui, "ctrl+w +"), `${sidebar}x${tallest}`)
      assert.equal(after(ui, "ctrl+w -"), `${sidebar}x${tallest - 1}`)
      assert.equal(after(ui, "9 9 9 ctrl+w -"), `${sidebar}x5`)
      assert.equal(after(ui, "ctrl+w +"), `${sidebar}x6`)
      focus(ui, "schema")
      assert.equal(after(ui, "9 9 9 ctrl+w >"), `${widest}x6`)
      assert.equal(after(ui, "ctrl+w <"), `${widest - 1}x6`)
      assert.equal(after(ui, "9 9 9 ctrl+w <"), "26x6")
      assert.equal(after(ui, "ctrl+w >"), "27x6")
    })

    test("Ctrl+w = puts back the sizes that follow the screen and the statement", async () => {
      const ui = await open(columns, rows)
      const before = ui.screen()
      after(ui, "3 ctrl+w >")
      ui.press("ctrl+j")
      focus(ui, "sql")
      after(ui, "3 ctrl+w +")
      assert.equal(after(ui, "ctrl+w ="), `${sidebar}x8`)
      focus(ui, "profiles")
      assert.equal(ui.screen(), before)
    })

    test("the zoom has all the room, and leaving it gives the resized panels back", async () => {
      const ui = await open(columns, rows)
      focus(ui, "sql")
      after(ui, "4 ctrl+w +")
      after(ui, "3 ctrl+w <")
      const resized = ui.screen()
      assert.equal(shown(ui), `${sidebar + 3}x12`)
      ui.press("+")
      assert.match(ui.screen(), /^╭─ 5 SQL/)
      assert.equal(ui.terminal.find("╭─ 6 "), null)
      ui.press("+")
      assert.equal(ui.screen(), resized)
    })

    test("Ctrl+w = keeps every size while a panel is zoomed, and says why until the zoom ends", async () => {
      const services = createFakeServices()
      const line = "(1/2/3/4):40 | 5:12/6"
      services.files.contents.set(panelSizesPath(services), JSON.stringify({ layout: line }))
      const ui = await open(columns, rows, services)
      const before = ui.screen()
      assert.equal(shown(ui), "40x12")
      ui.press("+", "ctrl+w", "=")
      assert.deepEqual(messages(ui), [
        "A zoomed panel has all the room. Leave the zoom to resize it.",
      ])
      assert.match(ui.screen(), /A zoomed panel has all the room\. Leave the zoom to resize it\./)
      ui.press("+")
      assert.deepEqual(messages(ui), [])
      assert.equal(ui.screen(), before)
      assert.equal(after(ui, "ctrl+w ="), `${sidebar}x8`)
    })

    test("the sizes are there again the next time", async () => {
      const ui = await open(columns, rows)
      focus(ui, "sql")
      after(ui, "4 ctrl+w +")
      after(ui, "6 ctrl+w <")
      const next = await restart(ui, columns, rows)
      assert.equal(shown(next), `${sidebar + 6}x12`)
      after(next, "ctrl+w =")
      assert.equal(shown(await restart(next, columns, rows)), `${sidebar}x8`)
    })
  })
}

test("a zoomed panel is not resized, and a message says why", async () => {
  const ui = await open(80, 24)
  for (const [panel, keys] of [
    ["sql", "ctrl+w +"],
    ["sql", "ctrl+w >"],
    ["schema", "ctrl+w +"],
  ] as const) {
    focus(ui, panel)
    ui.press("+", ...keys.split(" "))
    assert.deepEqual(messages(ui), [
      "A zoomed panel has all the room. Leave the zoom to resize it.",
    ])
    ui.press("+")
    assert.equal(shown(ui), "26x8", `${panel}: ${keys}`)
  }
})

test("a report has all the height, so it gets wider", async () => {
  const ui = await open(80, 24)
  focus(ui, "results")
  after(ui, "2 ctrl+w -")
  ui.press(":")
  ui.terminal.type("report sales-dashboard")
  ui.press("enter")
  await ui.settle()
  assert.equal(after(ui, "2 ctrl+w -"), "28x0")
  assert.equal(after(ui, "3 ctrl+w <"), "31x0")
  assert.equal(after(ui, "ctrl+w +"), "30x0")
  ui.press("escape", "escape")
  assert.equal(shown(ui), "30x10")
  assert.deepEqual(messages(ui), [])
})

describe("in a list", () => {
  const titles = ["1 Profiles", "2 Schema", "3 Changes", "4 Queries"]
  /** Where each list starts. */
  const tops = (ui: UiTest) => titles.map((title) => ui.terminal.find(`╭─ ${title}`)?.y).join(" ")

  test("Ctrl+w + and Ctrl+w - change the width on a short screen, where the lists are folded", async () => {
    const ui = await open(80, 24)
    for (const panel of ["profiles", "schema", "changes", "queries"] as const) {
      focus(ui, panel)
      const before = tops(ui)
      assert.equal(after(ui, "5 ctrl+w +"), "31x8", panel)
      assert.equal(after(ui, "5 ctrl+w -"), "26x8", panel)
      assert.equal(tops(ui), before)
    }
  })

  test("they move the border below on a tall one, or above the last list, and no other", async () => {
    for (const [panel, larger, smaller] of [
      ["profiles", "0 7 26 36", "0 4 26 36"],
      ["schema", "0 5 28 36", "0 5 25 36"],
      ["changes", "0 5 26 38", "0 5 26 35"],
      ["queries", "0 5 26 34", "0 5 26 37"],
    ] as const) {
      const ui = await open(160, 50)
      focus(ui, panel)
      assert.equal(tops(ui), "0 5 26 36")
      after(ui, "2 ctrl+w +")
      assert.equal(tops(ui), larger, panel)
      after(ui, "3 ctrl+w -")
      assert.equal(tops(ui), smaller, panel)
      assert.equal(after(ui, "ctrl+w ="), "34x8")
      assert.equal(tops(ui), "0 5 26 36")
    }
  })

  test("the heights come back when the screen is tall again", async () => {
    const ui = await open(160, 50)
    focus(ui, "changes")
    after(ui, "4 ctrl+w +")
    const before = ui.screen()
    ui.terminal.resize(80, 24)
    assert.equal(tops(ui), "0 3 6 19")
    ui.terminal.resize(160, 50)
    assert.equal(ui.screen(), before)
  })
})

test("a size that the screen has no room for comes back with the room", async () => {
  const ui = await open(160, 50)
  focus(ui, "sql")
  after(ui, "2 0 ctrl+w +")
  after(ui, "3 0 ctrl+w <")
  assert.equal(shown(ui), "64x28")
  ui.terminal.resize(80, 24)
  assert.equal(shown(ui), "46x15")
  // At the limit of this screen, nothing changes.
  after(ui, "ctrl+w +")
  after(ui, "ctrl+w <")
  ui.terminal.resize(60, 16)
  assert.equal(shown(ui), "26x7")
  ui.terminal.resize(160, 50)
  assert.equal(shown(ui), "64x28")
})

test("a long message takes its rows from Results first, then from a tall SQL panel", async () => {
  const ui = await open(80, 24)
  focus(ui, "sql")
  after(ui, "9 9 ctrl+w +")
  ui.update((state) => notify(state, "A sentence that is long. ".repeat(12), "error"))
  assert.equal(shown(ui), "26x11")
  ui.press("escape")
  assert.equal(shown(ui), "26x15")
})

test("the height that was chosen no longer follows the statement, until the reset", async () => {
  const ui = await open(160, 50)
  focus(ui, "sql")
  after(ui, "ctrl+w +")
  ui.press("i")
  for (let line = 0; line < 12; line++) {
    ui.press("enter")
  }
  ui.press("escape")
  assert.equal(shown(ui), "34x9")
  assert.equal(after(ui, "ctrl+w ="), "34x15")
})

test("a click goes to the panel that is drawn there after a resize", async () => {
  const ui = await open(80, 24)
  focus(ui, "schema")
  after(ui, "1 0 ctrl+w >")
  focus(ui, "results")
  ui.terminal.click(30, 12)
  assert.notEqual(ui.app.state.focus, "results")
  ui.terminal.click(38, 12)
  assert.equal(ui.app.state.focus, "results")
})

test("the keys arrive from a terminal and from the console of Windows", async () => {
  const ui = await open(80, 24)
  focus(ui, "sql")
  const { calls, type } = fakeConsole()
  const windows = openWindowsConsole(calls)
  assert.ok(windows)
  for (const [character, sizes] of [
    ["+", "26x9"],
    ["-", "26x8"],
    ["<", "27x8"],
    [">", "26x8"],
    ["<", "27x8"],
    ["=", "26x8"],
  ] as const) {
    type(`\x17${character}`)
    ui.terminal.input(windows.read())
    assert.equal(shown(ui), sizes, character)
  }
})

describe("the file of the sizes", () => {
  test("is written when they changed, without any connection", async () => {
    const ui = await open(80, 24)
    const next = await restart(ui, 80, 24)
    assert.equal(saved(next.services), undefined)
    focus(next, "sql")
    after(next, "ctrl+w +")
    await restart(next, 80, 24)
    assert.equal(saved(next.services), '{"layout":"1/2/3/4 | 5:9/6"}\n')
    const last = await open(80, 24, next.services)
    after(last, "ctrl+w =")
    await restart(last, 80, 24)
    assert.equal(saved(last.services), "{}\n")
  })

  test("does not replace what the user did before it was read", async () => {
    const services = createFakeServices()
    services.files.contents.set(panelSizesPath(services), '{"sidebarColumns":40,"sqlRows":12}')
    const ui = openUiTest({ services })
    focus(ui, "sql")
    after(ui, "ctrl+w +")
    await ui.settle()
    assert.equal(shown(ui), "26x9")
  })

  test("counts as none when it is damaged, or has only what was never released", async () => {
    for (const text of [
      "",
      "{",
      "null",
      "[]",
      "42",
      "{}",
      '{"layout":null}',
      '{"layout":["5 | 6"]}',
      '{"layout":""}',
      '{"layout":"5 | 7"}',
      '{"layout":"-5 | -6"}',
      '{"sidebarColumns":"40","sqlRows":-1}',
      '{"sidebarColumns":null,"sqlRows":null}',
      '{"sidebarHidden":true,"main":"side-by-side","resultsFirst":true,"sqlColumns":60}',
    ]) {
      assert.equal(parsePanelsFile(text), null, text)
      const services = createFakeServices()
      services.files.contents.set(panelSizesPath(services), text)
      const ui = await open(80, 24, services)
      assert.equal(shown(ui), "26x8", text)
      assert.deepEqual(messages(ui), [], text)
    }
  })

  test("of v0.1.3 has two sizes, which stay until something changes", async () => {
    const lineOf = (text: string) => {
      const layout = parsePanelsFile(text)
      return layout === null ? null : writePanelLayout(layout)
    }
    for (const [text, line] of [
      ['{"sidebarColumns":40,"sqlRows":12}', "(1/2/3/4):40 | 5:12/6"],
      ['{"sidebarColumns":40,"sqlRows":1.5}', "(1/2/3/4):40 | 5/6"],
      ['{"sidebarColumns":null,"sqlRows":12}', "1/2/3/4 | 5:12/6"],
      ['{"sidebarColumns":1e300,"sqlRows":10000}', "(1/2/3/4):9999 | 5:9999/6"],
      ['{"sidebarColumns":40,"sqlRows":12,"sidebarHidden":true}', "(1/2/3/4):40 | 5:12/6"],
      ['{"layout":"5 | 7","sidebarColumns":40}', "(1/2/3/4):40 | 5/6"],
      ['{"layout":"5 | 6","sidebarColumns":40}', "5 | 6"],
    ] as const) {
      assert.equal(lineOf(text), line, text)
    }
    const services = createFakeServices()
    const old = '{"sidebarColumns":40,"sqlRows":12}\n'
    services.files.contents.set(panelSizesPath(services), old)
    const ui = await open(160, 50, services)
    assert.equal(shown(ui), "40x12")
    const next = await restart(ui, 160, 50)
    assert.equal(saved(next.services), old)
    focus(next, "sql")
    assert.equal(after(next, "ctrl+w >"), "39x12")
    await restart(next, 160, 50)
    assert.equal(saved(next.services), '{"layout":"(1/2/3/4):39 | 5:12/6"}\n')
  })

  test("stops nothing when it cannot be read or written", async () => {
    const services = createFakeServices()
    const { readText, writeText } = services.files
    services.files.readText = (path) =>
      path === panelSizesPath(services)
        ? Promise.reject(new Error("Could not read panels.json."))
        : readText(path)
    const ui = await open(80, 24, services)
    assert.deepEqual(messages(ui), [])
    focus(ui, "sql")
    assert.equal(after(ui, "ctrl+w +"), "26x9")
    services.files.writeText = (path, text) =>
      path === panelSizesPath(services)
        ? Promise.reject(new Error("The disk is full."))
        : writeText(path, text)
    ui.app.detach()
    await ui.app.idle()
    assert.deepEqual(messages(ui), [])
  })
})
