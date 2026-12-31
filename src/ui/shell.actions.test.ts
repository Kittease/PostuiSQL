import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { openUiTest, type UiTest } from "../../test/helpers/ui.ts"
import { focusPanel, notify, openObject } from "./actions.ts"
import type { PanelId } from "./state.ts"
import { darkTheme } from "./theme.ts"

const orders = { kind: "table", relation: { schema: "public", name: "orders" } } as const

/** The number of the panel drawn as focused. */
function focused(ui: UiTest): string {
  const numbers = ["1", "2", "3", "4", "5", "6"].filter((number) => {
    const at = ui.terminal.find(`─ ${number} `)
    return at !== null && ui.terminal.cell(at.x + 2, at.y).fg === darkTheme.focus
  })
  return numbers.join(",")
}

/** The keys of a sequence, and the panel focused after each time it is pressed. */
type Step = readonly [keys: string, panel: string]

function walk(ui: UiTest, start: PanelId, steps: readonly Step[]): void {
  ui.update((state) => focusPanel(state, start))
  for (const [index, [keys, panel]] of steps.entries()) {
    ui.press(...keys.split(" "))
    assert.equal(focused(ui), panel, `${start}, step ${index + 1}: ${keys}`)
  }
}

for (const [columns, rows] of [
  [80, 24],
  [160, 50],
] as const) {
  describe(`at ${columns}x${rows}`, () => {
    test("Tab and Shift+Tab go around the panels", () => {
      const ui = openUiTest({ columns, rows })
      walk(ui, "profiles", [
        ["tab", "2"],
        ["tab", "3"],
        ["tab", "4"],
        ["tab", "5"],
        ["tab", "6"],
        ["tab", "1"],
        ["shift+tab", "6"],
        ["shift+tab", "5"],
        ["ctrl+w w", "6"],
        ["ctrl+w w", "1"],
      ])
    })

    for (const prefix of ["ctrl+", "ctrl+w "]) {
      test(`${prefix}h, j, k and l move on the screen`, () => {
        const ui = openUiTest({ columns, rows })
        walk(ui, "profiles", [
          [`${prefix}k`, "1"],
          [`${prefix}h`, "1"],
          [`${prefix}j`, "2"],
          [`${prefix}j`, "3"],
          [`${prefix}l`, "6"],
          [`${prefix}l`, "6"],
          [`${prefix}j`, "6"],
          [`${prefix}k`, "5"],
          [`${prefix}k`, "5"],
          [`${prefix}h`, "3"],
          [`${prefix}l`, "5"],
          [`${prefix}j`, "6"],
          [`${prefix}h`, "3"],
          [`${prefix}j`, "4"],
          [`${prefix}j`, "4"],
          [`${prefix}k`, "3"],
        ])
      })
    }

    test("g1 to g6 go to a panel by its number", () => {
      const ui = openUiTest({ columns, rows })
      walk(
        ui,
        "profiles",
        ["6", "1", "5", "2", "4", "3"].map((number): Step => [`g ${number}`, number]),
      )
    })

    test("+ zooms the focused panel, keeps zooming while moving, and puts the panels back", () => {
      const ui = openUiTest({ columns, rows })
      ui.press("g", "6")
      const before = ui.screen()
      ui.press("+")
      assert.match(ui.screen(), /^╭─ 6 {2}Results/)
      assert.equal(ui.terminal.find("1 Profiles"), null)
      ui.press("ctrl+k")
      assert.match(ui.screen(), /^╭─ 5 SQL/)
      ui.press("ctrl+j", "+")
      assert.equal(ui.screen(), before)
    })

    test("[ and ] go around the tabs that exist, from any panel", () => {
      const ui = openUiTest({ columns, rows })
      const shown = () => {
        const active = ["Results", "Structure", "Chart", "Explain", "Relations"].filter((title) => {
          const at = ui.terminal.find(` ${title} `)
          const { bg } = ui.terminal.cell(at?.x ?? 0, at?.y ?? 0)
          return at !== null && (bg === darkTheme.focus || bg === darkTheme.muted)
        })
        return active.join(",")
      }
      const after = (key: string) => {
        ui.press(key)
        return shown()
      }
      assert.equal(shown(), "Results")
      assert.deepEqual(["]", "]", "]"].map(after), ["Chart", "Explain", "Results"])
      ui.update((state) => openObject(state, orders))
      ui.press("g", "6")
      assert.deepEqual(["[", "[", "]", "]", "]"].map(after), [
        "Relations",
        "Explain",
        "Relations",
        "Results",
        "Structure",
      ])
    })
  })
}

test("a count repeats a move", () => {
  const ui = openUiTest()
  walk(ui, "profiles", [
    ["2 tab", "3"],
    ["5 shift+tab", "4"],
    ["9 9 9 9 9 9 9 9 9 ctrl+k", "1"],
    ["2 ctrl+j", "3"],
    ["1 2 ctrl+w w", "3"],
  ])
  ui.press("2", "]")
  assert.equal(ui.app.state.tab, "explain")
})

test("the keys typed so far are in the status line until they do something", () => {
  const ui = openUiTest()
  const status = () => (ui.terminal.screen()[22] ?? "").trim()
  assert.equal(status(), "NORMAL  not connected")
  for (const [key, pending] of [
    ["5", "5"],
    ["g", "5g"],
    ["escape", ""],
    ["g", "g"],
    ["z", ""],
    ["ctrl+w", "ctrl+w"],
    ["l", ""],
  ] as const) {
    ui.press(key)
    assert.ok(status().endsWith(pending === "" ? "connected" : `  ${pending}`), key)
  }
  assert.equal(focused(ui), "6")
})

test("pending keys and a notification are shown together, and the panels do not move", () => {
  // The first one only fits in the status line as long as no key is pending.
  for (const message of [
    "The server closed the connection. Connect once again.",
    "Could not reach db.example.com:5432. Check the host and the network.",
  ]) {
    const ui = openUiTest()
    ui.update((state) => notify(state, message, "error"))
    const panels = () => ui.terminal.screen().slice(0, -3)
    const before = panels()
    ui.press("4", "2", "g")
    assert.match(ui.screen(), /NORMAL {2}not.* {2}42g/)
    assert.ok(ui.screen().includes(message))
    assert.deepEqual(panels(), before)
  }
})

test("the status line shows the mode, each in its colour", () => {
  const ui = openUiTest()
  for (const [mode, color] of [
    ["normal", darkTheme.focus],
    ["visual", darkTheme.focus],
    ["insert", darkTheme.success],
    ["command", darkTheme.warning],
  ] as const) {
    ui.update((state) => {
      state.mode = mode
    })
    const at = ui.terminal.find(` ${mode.toUpperCase()} `)
    assert.ok(at, mode)
    assert.equal(ui.terminal.cell(at.x, at.y).bg, color, mode)
  }
})

test("in insert mode, the keys of the shell are left to the component", () => {
  const ui = openUiTest()
  ui.update((state) => {
    state.mode = "insert"
  })
  ui.press("q", "tab", "g", "6", "+", "?")
  assert.equal(focused(ui), "1")
  assert.equal(ui.stops(), 0)
})

describe("quitting", () => {
  test("a guard can veto q, and says why", () => {
    const ui = openUiTest()
    let queued = 2
    ui.app.guardQuit(() => {
      if (queued > 0) {
        notify(ui.app.state, `${queued} changes are not applied.`, "warning")
      }
      return queued === 0
    })
    ui.press("q")
    assert.equal(ui.stops(), 0)
    assert.match(ui.screen(), /2 changes are not applied\./)
    queued = 0
    ui.press("q")
    assert.equal(ui.stops(), 1)
  })

  test("the guards after the one that refuses are not asked", () => {
    const ui = openUiTest()
    const asked: string[] = []
    let first = false
    ui.app.guardQuit(() => {
      asked.push("first")
      return first
    })
    ui.app.guardQuit(() => {
      asked.push("second")
      return false
    })
    ui.press("q")
    assert.deepEqual(asked, ["first"])
    first = true
    ui.press("q")
    assert.deepEqual(asked, ["first", "first", "second"])
    assert.equal(ui.stops(), 0)
  })

  test("a refusal that no key caused is drawn", () => {
    const ui = openUiTest()
    ui.app.guardQuit(() => {
      notify(ui.app.state, "Stay a little.")
      return false
    })
    ui.app.quit()
    ui.terminal.settle()
    assert.match(ui.screen(), /Stay a little\./)
  })

  test("close does not ask the guards", () => {
    const ui = openUiTest()
    ui.app.guardQuit(() => false)
    ui.app.close()
    assert.equal(ui.stops(), 1)
  })
})
