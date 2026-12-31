import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { openUiTest, type UiTest } from "../../test/helpers/ui.ts"
import { createFakeServices } from "../core/fakes/index.ts"
import { cancelledError } from "../core/index.ts"
import { focusPanel, notify, openObject, showTab, toggleZoom } from "./actions.ts"
import { type AppState, mainPanels, type PanelId, sidebarPanels } from "./state.ts"
import { darkTheme } from "./theme.ts"

// Update the snapshots with: node --test --test-update-snapshots src/ui/app.test.ts
const asText = { serializers: [(value: string) => value] }

const titles: Record<PanelId, string> = {
  profiles: "1 Profiles",
  schema: "2 Schema",
  changes: "3 Changes",
  queries: "4 Queries & reports",
  sql: "5 SQL",
  results: "6  Results",
}
const order: readonly PanelId[] = [...sidebarPanels, ...mainPanels]

const orders = { kind: "table", relation: { schema: "public", name: "orders" } } as const

/** The screen the prototype opens on: the table `orders` of the first profile. */
function showOrders(state: AppState): void {
  state.profile = state.profiles.items[0] ?? null
  openObject(state, orders)
  focusPanel(state, "schema")
}

/** The number, the title and the corner of a panel, as they are drawn. */
function look(ui: UiTest, id: PanelId) {
  const at = ui.terminal.find(titles[id])
  assert.ok(at, `${id} is not on the screen`)
  return {
    corner: ui.terminal.cell(at.x - 3, at.y),
    number: ui.terminal.cell(at.x, at.y),
    title: ui.terminal.cell(at.x + 3, at.y),
  }
}

for (const [columns, rows] of [
  [80, 24],
  [160, 50],
] as const) {
  describe(`at ${columns}x${rows}`, () => {
    test("the screen has the structure of the prototype", async (t) => {
      const ui = openUiTest({ columns, rows })
      await ui.settle()
      ui.update(showOrders)
      t.assert.snapshot(ui.screen(), asText)
    })

    test("zoom fills the work area with the focused panel, and restores", async (t) => {
      const ui = openUiTest({ columns, rows })
      await ui.settle()
      ui.update(showOrders)
      const before = ui.screen()
      for (const id of order) {
        ui.update((state) => {
          focusPanel(state, id)
          toggleZoom(state)
        })
        const lines = ui.terminal.screen()
        assert.ok(lines[0]?.startsWith(`╭─ ${titles[id]}`), id)
        assert.equal(lines[0]?.length, columns)
        assert.match(lines[rows - 3] ?? "", /^╰─.*─╯$/)
        for (const other of order.filter((candidate) => candidate !== id)) {
          assert.equal(ui.terminal.find(titles[other]), null, `${other} behind ${id}`)
        }
        if (id === "results") {
          t.assert.snapshot(ui.screen(), asText)
        }
        ui.update(toggleZoom)
      }
      ui.update((state) => focusPanel(state, "schema"))
      assert.equal(ui.screen(), before)
    })

    test("the focus changes the border and the title of one panel", async () => {
      const ui = openUiTest({ columns, rows })
      await ui.settle()
      for (const focused of order) {
        ui.update((state) => focusPanel(state, focused))
        for (const id of order) {
          const { corner, number, title } = look(ui, id)
          const on = id === focused
          assert.equal(corner.fg, on ? darkTheme.focus : darkTheme.border, `${id}: border`)
          assert.equal(number.fg, on ? darkTheme.focus : darkTheme.muted, `${id}: number`)
          assert.equal(number.bold, on, `${id}: number`)
          if (id === "results") {
            assert.equal(title.bg, on ? darkTheme.focus : darkTheme.muted)
          } else {
            assert.equal(title.fg, on ? darkTheme.text : darkTheme.muted, `${id}: title`)
            assert.equal(title.bold, on, `${id}: title`)
          }
        }
      }
    })
  })
}

test("below the minimum size, only a message is shown, until there is room again", async () => {
  const ui = openUiTest()
  await ui.settle()
  const before = ui.screen()
  for (const [columns, rows] of [
    [59, 24],
    [80, 15],
    [20, 6],
    [1, 1],
  ] as const) {
    ui.terminal.resize(columns, rows)
    const shown = ui.screen()
    assert.doesNotMatch(shown, /[╭│╰]|NORMAL|quit/)
    if (columns >= 20) {
      const sentence = shown.trim().split(/\s+/).join(" ")
      assert.equal(
        sentence,
        `PostuiSQL needs a terminal of at least 60x16. This one is ${columns}x${rows}: make it larger.`,
      )
    }
  }
  ui.terminal.resize(80, 24)
  assert.equal(ui.screen(), before)
})

test("at the minimum size, every panel is there and the active tab is visible", async (t) => {
  const ui = openUiTest({ columns: 60, rows: 16 })
  await ui.settle()
  ui.update((state) => {
    showOrders(state)
    showTab(state, "relations")
  })
  t.assert.snapshot(ui.screen(), asText)
  ui.update((state) => showTab(state, "structure"))
  assert.match(ui.screen(), /6 {2}Results {2}Structure … /)
})

test("on a short terminal, the last focused sidebar panel is the one expanded", async () => {
  const ui = openUiTest()
  await ui.settle()
  assert.match(ui.screen(), /shop-prod/)
  ui.update((state) => focusPanel(state, "changes"))
  // Without the last line: the hints follow the focus.
  const panelLines = () => ui.terminal.screen().slice(0, -1).join("\n")
  const expanded = panelLines()
  assert.match(expanded, /shop-local/)
  assert.doesNotMatch(expanded, /shop-staging/)
  ui.update((state) => focusPanel(state, "sql"))
  assert.equal(panelLines(), expanded)
})

test("Structure and Relations are only there for a table", async () => {
  const ui = openUiTest()
  await ui.settle()
  assert.match(ui.screen(), /6 {2}Results {2}Chart {2}Explain ─/)
  ui.update((state) => {
    openObject(state, orders)
    showTab(state, "structure")
  })
  assert.match(ui.screen(), /Results {2}Structure {2}Chart {2}Explain {2}Relations/)
  assert.match(ui.screen(), /Connect to a profile to see how the table is made/)
  ui.update((state) => {
    state.open = { kind: "query", title: "scratch" }
  })
  assert.match(ui.screen(), /5 SQL · scratch/)
  assert.match(ui.screen(), /The rows will appear here/)
})

test("the status line shows the profile, what is open and read-only", async () => {
  const ui = openUiTest()
  await ui.settle()
  assert.match(ui.screen(), /NORMAL {2}not connected\n/)
  ui.update((state) => {
    showOrders(state)
    state.profile = state.profiles.items[2] ?? null
  })
  assert.match(ui.screen(), /NORMAL {2}shop-prod › public\.orders {3}READ-ONLY\n/)
})

test("a long notification leaves the profile and the read-only badge as they were", async () => {
  const ui = openUiTest()
  await ui.settle()
  ui.update((state) => {
    showOrders(state)
    state.profile = state.profiles.items[2] ?? null
    notify(state, "Could not reach db.example.com:5432. Check the host and the network.", "error")
  })
  const [message, status] = ui.terminal.screen().slice(21)
  assert.equal(message, " Could not reach db.example.com:5432. Check the host and the network.")
  assert.match(status ?? "", /NORMAL {2}shop-prod › public\.orders {3}READ-ONLY$/)
  const at = ui.terminal.find("Could not")
  assert.ok(at)
  assert.equal(ui.terminal.cell(at.x, at.y).fg, darkTheme.error)
})

describe("effects", () => {
  test("the screen is drawn before the services answer, and again after", async () => {
    const services = createFakeServices()
    services.config.profiles.pause()
    const ui = openUiTest({ services })
    assert.match(ui.screen(), /Loading…/)
    services.config.profiles.resume()
    await ui.settle()
    assert.doesNotMatch(ui.screen(), /Loading…/)
    assert.match(ui.screen(), /○ shop-local +repo/)
  })

  test("a failure is reported in the panel and in the status line", async () => {
    const services = createFakeServices()
    services.config.profiles.failNext(new Error("Could not read profiles.toml."))
    const ui = openUiTest({ services })
    await ui.settle()
    assert.match(ui.screen(), /│ Could not be read/)
    assert.match(ui.screen(), /Could not read profiles\.toml\.\n/)
  })

  test("a problem in a file is reported beside the profiles that could be read", async () => {
    const services = createFakeServices()
    const message = "The port of shop is not a number."
    services.config.profiles.problems = [{ file: "profiles.toml", line: 2, key: null, message }]
    const ui = openUiTest({ services })
    await ui.settle()
    assert.match(ui.screen(), /shop-local/)
    assert.ok(ui.screen().includes(message))
  })

  test("cancelled work is not reported as an error", async () => {
    const ui = openUiTest()
    await ui.settle()
    ui.app.run(() => Promise.reject(cancelledError()))
    await ui.settle()
    assert.deepEqual(ui.app.state.notifications, [])
  })

  test("without profiles, the panel says so", async () => {
    const services = createFakeServices()
    services.config.profiles.items = []
    const ui = openUiTest({ services })
    await ui.settle()
    assert.match(ui.screen(), /No profiles yet/)
  })
})

test("q closes the app, also when the screen is too small", () => {
  const ui = openUiTest()
  ui.press("x")
  assert.equal(ui.stops(), 0)
  ui.press("q")
  assert.equal(ui.stops(), 1)
  ui.terminal.resize(20, 5)
  ui.press("q")
  assert.equal(ui.stops(), 2)
})
