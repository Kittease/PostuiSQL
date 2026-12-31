import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { openUiTest, type UiTest } from "../../../test/helpers/ui.ts"
import { createFakeServices, type FakeServices, sampleProfiles } from "../../core/fakes/index.ts"
import { focusPanel, notify, showTab } from "../actions.ts"
import { openSample } from "../demo.ts"
import { openStart } from "../start.ts"
import type { PanelId } from "../state.ts"
import { panelSizesPath } from "./panel-sizes.ts"

const sizes = [
  [80, 24],
  [160, 50],
] as const

const sidebar = ["1 Profiles", "2 Schema", "3 Changes", "4 Queries"] as const

async function open(columns = 80, rows = 24, services = createFakeServices()): Promise<UiTest> {
  const ui = openUiTest({ columns, rows, services })
  await ui.settle()
  return ui
}

/** The app on the rows of a table, with the focus on them. */
async function openRows(columns = 80, rows = 24, services?: FakeServices): Promise<UiTest> {
  const ui = await open(columns, rows, services)
  ui.app.run(() => openSample(ui.app))
  await ui.settle()
  return ui
}

/** Closes the app and opens it again with the same files. */
async function restart(ui: UiTest): Promise<UiTest> {
  ui.app.detach()
  await ui.app.idle()
  const { columns, rows } = ui.terminal.frame.rect
  return open(columns, rows, ui.services)
}

const focus = (ui: UiTest, panel: PanelId) => ui.update((state) => focusPanel(state, panel))
const focused = (ui: UiTest) => ui.app.state.focus
const toggle = (ui: UiTest) => ui.press("ctrl+w", "s")
const messages = (ui: UiTest) => ui.app.state.notifications.map(({ message }) => message)
const saved = (services: FakeServices) => services.files.contents.get(panelSizesPath(services))

async function command(ui: UiTest, line: string): Promise<void> {
  ui.press(":")
  ui.terminal.type(line)
  ui.press("enter")
  await ui.settle()
}

/** The lists on the screen. */
function shownLists(ui: UiTest): string[] {
  return sidebar.filter((title) => ui.terminal.find(`╭─ ${title}`) !== null)
}

/** Whether the sidebar is on the screen: all of its panels are, or none. */
function isShown(ui: UiTest): boolean {
  const found = shownLists(ui)
  assert.ok(found.length === 0 || found.length === sidebar.length, ui.screen())
  return found.length > 0
}

/** Checks that SQL and Results have every column, one above the other. */
function assertWhole(ui: UiTest): void {
  assert.equal(isShown(ui), false)
  const { columns, rows } = ui.terminal.frame.rect
  const lines = ui.terminal.screen()
  const results = ui.terminal.find("╭─ 6 ")
  assert.equal(results?.x, 0, ui.screen())
  const y = results?.y ?? 0
  for (const [row, border] of [
    [0, /^╭─ 5 SQL.*╮$/],
    [y - 1, /^╰.*╯$/],
    [y, /^╭─ 6 .*╮$/],
    [rows - 3, /^╰.*╯$/],
  ] as const) {
    const line = lines[row] ?? ""
    assert.match(line, border)
    assert.equal(line.length, columns)
  }
}

for (const [columns, rows] of sizes) {
  describe(`at ${columns}x${rows}`, () => {
    test("Ctrl+w s gives the columns of the sidebar to SQL and Results, and back", async () => {
      const ui = await openRows(columns, rows)
      const before = ui.screen()
      toggle(ui)
      assertWhole(ui)
      assert.equal(focused(ui), "results")
      toggle(ui)
      assert.equal(ui.screen(), before)
    })

    test("the sizes that were changed are there again", async () => {
      const ui = await openRows(columns, rows)
      ui.press("5", "ctrl+w", "<", "3", "ctrl+w", "-")
      const before = ui.screen()
      toggle(ui)
      assertWhole(ui)
      assert.equal(ui.terminal.find("╭─ 6 ")?.y, 11)
      toggle(ui)
      assert.equal(ui.screen(), before)
    })

    test(":sidebar does the same", async () => {
      const ui = await openRows(columns, rows)
      await command(ui, "sidebar")
      assertWhole(ui)
      await command(ui, "sidebar")
      assert.equal(isShown(ui), true)
    })

    test("the last line says how to show it again, only while it is hidden", async () => {
      const ui = await openRows(columns, rows)
      const hint = /Ctrl\+w s sidebar · \? help/
      assert.doesNotMatch(ui.screen(), hint)
      toggle(ui)
      for (const panel of ["sql", "results"] as const) {
        focus(ui, panel)
        assert.match(ui.terminal.screen().at(-1) ?? "", hint, panel)
      }
      ui.press("+")
      assert.doesNotMatch(ui.screen(), hint)
    })

    test("the zoom keeps it hidden, and keeps it shown", async () => {
      const ui = await openRows(columns, rows)
      for (const shown of [false, true]) {
        toggle(ui)
        const before = ui.screen()
        ui.press("+")
        assert.equal(ui.terminal.find("╭─ 5 "), null)
        ui.press("+")
        assert.equal(ui.screen(), before)
        assert.equal(isShown(ui), shown)
      }
    })

    test("the zoom of a block keeps it hidden", async () => {
      const ui = await openRows(columns, rows)
      toggle(ui)
      await command(ui, "report sales-dashboard")
      const before = ui.screen()
      assert.equal(isShown(ui), false)
      assert.match(before, /^╭─ 6 /)
      ui.press("z")
      assert.notEqual(ui.screen(), before)
      assert.equal(isShown(ui), false)
      ui.press("z")
      assert.equal(ui.screen(), before)
    })

    test("it is still hidden the next time, and as wide once shown", async () => {
      const ui = await open(columns, rows)
      ui.press("4", "ctrl+w", ">")
      const width = ui.terminal.find("╭─ 6 ")?.x
      toggle(ui)
      const next = await restart(ui)
      assertWhole(next)
      assert.equal(focused(next), "results")
      toggle(next)
      assert.equal(next.terminal.find("╭─ 6 ")?.x, width)
      assert.equal(isShown(await restart(next)), true)
    })
  })
}

describe("the focus", () => {
  test("goes from the sidebar to the main panel that had it last", async () => {
    for (const main of ["sql", "results"] as const) {
      for (const side of ["profiles", "schema", "changes", "queries"] as const) {
        const ui = await open()
        focus(ui, main)
        focus(ui, side)
        toggle(ui)
        assert.equal(focused(ui), main, side)
        // Showing it again does not take the focus back.
        toggle(ui)
        assert.equal(focused(ui), main, side)
      }
    }
  })

  test("goes to the report that hides the SQL panel", async () => {
    const ui = await open()
    focus(ui, "sql")
    await command(ui, "report sales-dashboard")
    focus(ui, "queries")
    toggle(ui)
    assert.equal(focused(ui), "results")
  })

  test("does not reach a hidden sidebar with Tab, Shift+Tab nor Ctrl+h", async () => {
    const ui = await open()
    focus(ui, "sql")
    toggle(ui)
    const path = ["tab", "tab", "shift+tab", "ctrl+h", "ctrl+k", "ctrl+h", "ctrl+l", "ctrl+j"].map(
      (key) => {
        ui.press(key)
        return focused(ui)
      },
    )
    assert.deepEqual(path, ["results", "sql", "results", "results", "sql", "sql", "sql", "results"])
    ui.press("ctrl+w", "h")
    assert.equal(focused(ui), "results")
    assertWhole(ui)
  })

  test("goes to a list with g1 to g4, which show that one, and Ctrl+w s has them all", async () => {
    for (const [index, id] of (["profiles", "schema", "changes", "queries"] as const).entries()) {
      const ui = await open()
      toggle(ui)
      ui.press("g", String(index + 1))
      assert.equal(focused(ui), id)
      assert.deepEqual(shownLists(ui), [sidebar[index]])
      ui.press("g", "6")
      assert.deepEqual(shownLists(ui), [sidebar[index]])
      toggle(ui)
      assertWhole(ui)
      toggle(ui)
      assert.equal(isShown(ui), true)
    }
  })

  test("stays where it is with g5 and g6, and the sidebar stays hidden", async () => {
    const ui = await open()
    toggle(ui)
    ui.press("g", "5")
    assert.equal(focused(ui), "sql")
    ui.press("g", "6")
    assertWhole(ui)
  })

  test("goes to a zoomed panel of the sidebar, which is there when the zoom ends", async () => {
    const ui = await open()
    toggle(ui)
    ui.press("+", "g", "2")
    assert.match(ui.screen(), /^╭─ 2 Schema/)
    assert.equal(ui.terminal.find("╭─ 1 "), null)
    ui.press("+")
    assert.deepEqual(shownLists(ui), ["2 Schema"])
    assert.equal(focused(ui), "schema")
  })

  test("goes to the row of a change that failed without the sidebar", async () => {
    const ui = await openRows()
    toggle(ui)
    const order = { schema: "public", name: "orders" }
    ui.update(({ queue }) =>
      queue.update(
        { kind: "stored", relation: order, key: [{ column: "id", value: "1063" }] },
        // Not what the row holds: it changed elsewhere.
        { column: "status", from: "nope", to: { kind: "value", value: "void" } },
      ),
    )
    await command(ui, "w")
    ui.press("enter")
    await ui.settle()
    assert.match(ui.screen(), /Failed: public\.orders #1063/)
    ui.press("enter")
    await ui.settle()
    assertWhole(ui)
    assert.equal(ui.app.state.grid?.row, 1)
  })
})

test("a zoomed panel keeps all the room, and a message says why", async () => {
  const ui = await openRows()
  ui.press("+")
  toggle(ui)
  assert.deepEqual(messages(ui), [
    "A zoomed panel has all the room. Leave the zoom to hide or show the sidebar.",
  ])
  ui.press("+")
  assert.equal(isShown(ui), true)
})

test("no width changes while it is hidden, and a message says how to show it", async () => {
  const ui = await openRows()
  toggle(ui)
  ui.press("ctrl+w", ">", "ctrl+w", "<")
  assert.deepEqual(messages(ui), [
    "The sidebar is hidden, so no width can change. Ctrl+w s shows it again.",
  ])
  toggle(ui)
  assert.equal(ui.terminal.find("╭─ 6 ")?.x, 26)
})

test("the heights change while it is hidden, and Ctrl+w = does not show it", async () => {
  const ui = await openRows()
  ui.press("4", "ctrl+w", "<")
  toggle(ui)
  ui.press("2", "ctrl+w", "-")
  assert.equal(ui.terminal.find("╭─ 6 ")?.y, 10)
  ui.press("ctrl+w", "=")
  assertWhole(ui)
  assert.equal(ui.terminal.find("╭─ 6 ")?.y, 8)
  toggle(ui)
  assert.equal(ui.terminal.find("╭─ 6 ")?.x, 26)
})

test("nothing overlaps on the smallest screen, with a long message neither", async () => {
  const ui = await openRows(60, 16)
  const before = ui.screen()
  toggle(ui)
  assertWhole(ui)
  assert.match(ui.terminal.screen().at(-1) ?? "", /^ .* · Ctrl\+w s sidebar · \? help *$/)
  for (const tab of ["structure", "chart", "explain", "relations", "results"] as const) {
    ui.update((state) => showTab(state, tab))
    assertWhole(ui)
  }
  ui.update((state) => notify(state, "A sentence that is long. ".repeat(8), "error"))
  assert.equal(ui.terminal.find("╭─ 6 ")?.x, 0)
  assert.equal(isShown(ui), false)
  ui.press("escape")
  toggle(ui)
  assert.equal(ui.screen(), before)
})

test("a click goes to the panel that has the columns of the sidebar", async () => {
  const ui = await openRows()
  toggle(ui)
  ui.terminal.click(3, 2)
  assert.equal(focused(ui), "sql")
  ui.terminal.click(3, 12)
  assert.equal(focused(ui), "results")
  assertWhole(ui)
})

test("the help lists the key and the command", async () => {
  const ui = await open(160, 50)
  ui.press("?", "/")
  ui.terminal.type("hide the sidebar")
  assert.match(ui.screen(), /Ctrl\+w s +hide the sidebar, or show it again/)
  ui.press("escape", "/")
  ui.terminal.type(":sidebar")
  assert.match(ui.screen(), /:sidebar +hide or show the panels on the left/)
})

test("a profile opens with the sidebar as it was left", async () => {
  const services = createFakeServices()
  services.files.contents.set(panelSizesPath(services), '{"layout":"5/6"}')
  const ui = openUiTest({ services })
  const profile = sampleProfiles.find(({ name }) => name === "shop-staging")
  assert.ok(profile)
  ui.app.run(() => openStart(ui.app, { kind: "profile", profile }))
  await ui.settle()
  assert.equal(ui.app.state.profile?.name, "shop-staging")
  assert.equal(focused(ui), "results")
  assertWhole(ui)
})

describe("the file", () => {
  test("has a layout without the lists only while they are hidden", async () => {
    const ui = await open()
    toggle(ui)
    const next = await restart(ui)
    assert.equal(saved(next.services), '{"layout":"5/6","sidebar":[1,2,3,4]}\n')
    toggle(next)
    const last = await restart(next)
    assert.equal(saved(last.services), "{}\n")
  })

  test("keeps the width of the lists while they are hidden", async () => {
    const ui = await open()
    ui.press("4", "ctrl+w", ">")
    toggle(ui)
    const next = await restart(ui)
    assert.equal(saved(next.services), '{"layout":"(-1/-2/-3/-4):30 | 5/6","sidebar":[1,2,3,4]}\n')
    assertWhole(next)
  })
})

test("with only lists on the screen, they stay, and a message says why", async () => {
  const services = createFakeServices()
  services.files.contents.set(panelSizesPath(services), '{"layout":"1/2/3/4"}')
  const ui = await open(80, 24, services)
  const before = ui.screen()
  toggle(ui)
  assert.deepEqual(messages(ui), [
    "Only the sidebar is shown. Show SQL with g5 or Results with g6 to hide it.",
  ])
  ui.press("escape")
  assert.equal(ui.screen(), before)
  ui.press("g", "6")
  assert.notEqual(ui.terminal.find("╭─ 6 "), null)
  assert.equal(ui.terminal.find("╭─ 5 "), null)
  toggle(ui)
  assert.equal(ui.terminal.find("╭─ 6 ")?.x, 0)
})
