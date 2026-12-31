import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { openUiTest, type UiTest } from "../../../test/helpers/ui.ts"
import { createFakeServices, type FakeServices } from "../../core/fakes/index.ts"
import { parsePanelLayout, writePanelLayout } from "../../core/index.ts"
import { focusPanel, notify } from "../actions.ts"
import { openSample } from "../demo.ts"
import { panelIds } from "../panel-ids.ts"
import { numberOf } from "../place-layout.ts"
import type { PanelId } from "../state.ts"
import { chosenLayout } from "./arrangement.ts"
import { panelSizesPath } from "./panel-sizes.ts"

// Update the snapshots with: node --test --test-update-snapshots src/ui/panel-sizes/move-panel.test.ts
const asText = { serializers: [(value: string) => value] }

process.env.TZ = "UTC"

interface Options {
  readonly columns?: number
  readonly rows?: number
  readonly services?: FakeServices
}

/** The app on the rows of a table, with a layout in its file, or without a file. */
async function open(line: string | null, options: Options = {}): Promise<UiTest> {
  const { columns = 160, rows = 50, services = createFakeServices() } = options
  if (line !== null) {
    services.files.contents.set(panelSizesPath(services), JSON.stringify({ layout: line }))
  }
  const ui = openUiTest({ columns, rows, services })
  await ui.settle()
  ui.app.run(() => openSample(ui.app))
  await ui.settle()
  return ui
}

/** Presses the keys of a sequence, such as `ctrl+w 2 J`. */
const press = (ui: UiTest, keys: string) => ui.press(...keys.split(" "))
const focus = (ui: UiTest, panel: PanelId) => ui.update((state) => focusPanel(state, panel))
const focused = (ui: UiTest) => numberOf(ui.app.state.focus)
const line = (ui: UiTest) => writePanelLayout(chosenLayout(ui.app.state))
const written = (text: string) => writePanelLayout(parsePanelLayout(text))
const messages = (ui: UiTest) => ui.app.state.notifications.map(({ message }) => message)
const sqlOf = (ui: UiTest) => ui.app.state.editor.vim.buffer.text
const quiet = (ui: UiTest) =>
  ui.update((state) => {
    state.notifications = []
  })

/** The numbers of the panels on the screen. */
function onScreen(ui: UiTest): string {
  return [1, 2, 3, 4, 5, 6].filter((n) => ui.terminal.find(`╭─ ${n} `) !== null).join("")
}

/** Checks that the borders on the first and the last row of the panels fill the screen. */
function assertWhole(ui: UiTest, context: string): void {
  const { columns, rows } = ui.terminal.frame.rect
  const lines = ui.terminal.screen()
  for (const [row, border] of [
    [0, /^(╭[^╭╮]*╮)+$/],
    [rows - 3, /^(╰[^╰╯]*╯)+$/],
  ] as const) {
    assert.match(lines[row] ?? "", border, context)
    assert.equal(lines[row]?.length, columns, context)
  }
}

async function command(ui: UiTest, text: string): Promise<void> {
  ui.press(":")
  ui.terminal.type(text)
  ui.press("enter")
  await ui.settle()
}

const layouts = ["1/2/3/4 | 5/6", "2/5 | 6", "6/(1/2/3/4 | 5)"] as const

/** What each key gives in SQL, on each of these layouts. */
const moves = [
  ["ctrl+w H", "5 | 1/2/3/4 | 6", "5 | -1/-3/-4 | 2 | 6", "5 | 6/1/2/3/4"],
  ["ctrl+w J", "(1/2/3/4 | 6)/5", "(-1/-3/-4 | 2 | 6)/5", "6/1/2/3/4/5"],
  ["ctrl+w K", "5/(1/2/3/4 | 6)", "5/(-1/-3/-4 | 2 | 6)", "5/6/1/2/3/4"],
  ["ctrl+w L", "1/2/3/4 | 6 | 5", "-1/-3/-4 | 2 | 6 | 5", "6/1/2/3/4 | 5"],
  ["ctrl+w 6 L", "1/2/3/4 | 6 | 5", "-1/-3/-4 | 2 | 6 | 5", "(6 | 5)/1/2/3/4"],
  ["ctrl+w 2 J", "1/2/5/3/4 | 6", "2/5 | 6", "6/1/2/5/3/4"],
  ["2 ctrl+w H", "1/(5 | 2)/3/4 | 6", "-1/-3/-4 | 5 | 2 | 6", "6/1/(5 | 2)/3/4"],
  ["2 ctrl+w K", "1/5/2/3/4 | 6", "5/2 | 6", "6/1/5/2/3/4"],
  ["ctrl+w x", "1/2/3/4 | 6/5", "5/2 | 6", "6/(5 | 1/2/3/4)"],
  ["2 ctrl+w x", "1/5/3/4 | 2/6", "5/2 | 6", "6/(1/5/3/4 | 2)"],
  ["ctrl+w 2 x", "1/5/3/4 | 2/6", "5/2 | 6", "6/(1/5/3/4 | 2)"],
  ["ctrl+w r", "1/2/3/4 | 6/5", "5/2 | 6", "6/(5 | 1/2/3/4)"],
  ["ctrl+w R", "1/2/3/4 | 6/5", "5/2 | 6", "6/(5 | 1/2/3/4)"],
  ["ctrl+w 2 r", ...layouts],
] as const

for (const [columns, rows] of [
  [60, 16],
  [80, 24],
  [160, 50],
] as const) {
  test(`each key works from the SQL editor at ${columns}x${rows}, and leaves the focus there`, async () => {
    for (const [keys, ...expected] of moves) {
      for (const [index, layout] of layouts.entries()) {
        const ui = await open(layout, { columns, rows })
        press(ui, "g 5")
        quiet(ui)
        const text = sqlOf(ui)
        press(ui, keys)
        const context = `${keys} in ${layout}`
        assert.equal(line(ui), written(expected[index] ?? ""), context)
        assert.equal(focused(ui), 5, context)
        assert.equal(sqlOf(ui), text, context)
        await ui.settle()
        quiet(ui)
        assertWhole(ui, context)
        assert.ok(onScreen(ui).includes("5"), context)
      }
    }
  })
}

test("the keys work in every panel", async () => {
  for (const id of panelIds) {
    const ui = await open(null)
    focus(ui, id)
    const own = numberOf(id)
    press(ui, "ctrl+w H")
    assert.ok(line(ui).startsWith(`${own} | `), `${id}: ${line(ui)}`)
    press(ui, "ctrl+w x")
    assert.ok(!line(ui).startsWith(`${own} | `), `${id}: ${line(ui)}`)
    press(ui, "ctrl+w R")
    assert.ok(line(ui).startsWith(`${own} | `), `${id}: ${line(ui)}`)
    assert.equal(focused(ui), own)
    assert.deepEqual(messages(ui), [])
  }
})

describe("the layouts of the design are reached with their keys at 120x30", () => {
  const size = { columns: 120, rows: 30 }

  test("only SQL on the left, and Results on the right", async (t) => {
    const ui = await open(null, size)
    for (const keys of ["g 6", "ctrl+w L", "ctrl+w s"]) {
      press(ui, keys)
    }
    assert.equal(line(ui), "5 | 6")
    t.assert.snapshot(ui.screen(), asText)
  })

  test("Schema and SQL on the left, and Results on the whole right", async (t) => {
    const ui = await open(null, size)
    for (const keys of ["g 6", "ctrl+w L", "g 5", "ctrl+w 2 J"]) {
      press(ui, keys)
    }
    for (const panel of ["1", "3", "4"]) {
      press(ui, `g ${panel}`)
      press(ui, "ctrl+w c")
    }
    press(ui, "g 6")
    quiet(ui)
    t.assert.snapshot(ui.screen(), asText)
    // The hidden lists have another place, but the screen is that of the line in the design.
    const same = await open("2/5 | 6", size)
    assert.equal(ui.screen(), same.screen())
  })

  test("Results on top over the whole width, and the rest below", async (t) => {
    const ui = await open(null, size)
    press(ui, "g 6")
    press(ui, "ctrl+w K")
    assert.equal(line(ui), "6/(1/2/3/4 | 5)")
    t.assert.snapshot(ui.screen(), asText)
  })
})

describe("a count that is no place to go", () => {
  test("says why, and changes nothing", async () => {
    const ui = await open("2/-3/5 | 6")
    press(ui, "g 5")
    const before = line(ui)
    for (const last of ["H", "J", "K", "L", "x"]) {
      for (const [count, message] of [
        ["5", "Panel 5 is this one. Type the number of another panel."],
        ["3", "Panel 3 is hidden. g3 shows it again."],
        ["7", "There is no panel 7. Each panel has its number, 1 to 6, in its border."],
        ["1 2", "There is no panel 12. Each panel has its number, 1 to 6, in its border."],
      ] as const) {
        for (const keys of [`ctrl+w ${count} ${last}`, `${count} ctrl+w ${last}`]) {
          press(ui, keys)
          assert.deepEqual(messages(ui), [message], keys)
          assert.equal(line(ui), before, keys)
          quiet(ui)
        }
      }
    }
  })

  test("says how to show a hidden panel with the keys of the user", async () => {
    for (const [keys, message] of [
      [["f3"], "Panel 3 is hidden. F3 shows it again."],
      [[], "Panel 3 is hidden. Show it to move a panel there."],
    ] as const) {
      const services = createFakeServices()
      const { value } = services.config.loadedSettings
      const override = { action: "panel.changes", context: null, file: "config.toml", keys }
      services.config.loadedSettings = { value: { ...value, keys: [override] }, problems: [] }
      const ui = await open("2/-3/5 | 6", { services })
      press(ui, "ctrl+w 3 J")
      assert.deepEqual(messages(ui), [message])
    }
  })
})

test("the only panel shown cannot move, and a message says why", async () => {
  for (const keys of ["ctrl+w H", "ctrl+w 2 J", "ctrl+w x", "ctrl+w r", "ctrl+w R"]) {
    const ui = await open("6")
    press(ui, keys)
    assert.deepEqual(messages(ui), [
      "This is the only panel shown, so it cannot move. Show another one to move it.",
    ])
    assert.equal(line(ui), "6")
  }
})

test("a zoomed panel stays, and a message says why", async () => {
  for (const keys of ["ctrl+w H", "ctrl+w 2 J", "ctrl+w x", "ctrl+w r", "ctrl+w R"]) {
    const ui = await open(null)
    ui.press("+")
    press(ui, keys)
    assert.deepEqual(messages(ui), ["A zoomed panel has all the room. Leave the zoom to move it."])
    ui.press("+")
    assert.equal(line(ui), "1/2/3/4 | 5/6")
  }
})

test("a report moves as Results, and SQL is where it was when it closes", async () => {
  const ui = await open(null)
  await command(ui, "report sales-dashboard")
  quiet(ui)
  for (const [keys, expected] of [
    ["ctrl+w K", "6/(1/2/3/4 | 5)"],
    ["ctrl+w x", "(1/2/3/4 | 5)/6"],
    ["ctrl+w 2 L", "1/(2 | 6)/3/4 | 5"],
    ["ctrl+w L", "1/2/3/4 | 5 | 6"],
    // SQL is not on the screen: the lists are next to the report.
    ["ctrl+w x", "6 | 5 | 1/2/3/4"],
  ] as const) {
    press(ui, keys)
    assert.equal(line(ui), expected, keys)
    assertWhole(ui, keys)
  }
  assert.deepEqual(messages(ui), [])
  press(ui, "ctrl+w 5 H")
  assert.deepEqual(messages(ui), ["The report hides panel 5. Close it to move a panel there."])
  quiet(ui)
  ui.press("escape")
  await ui.settle()
  assert.equal(ui.app.state.report.opened, null)
  assert.equal(onScreen(ui), "123456")
  assert.equal(line(ui), "6 | 5 | 1/2/3/4")
})

test("a panel that left for want of room comes back when another one goes next to it", async () => {
  for (const [keys, expected, shown] of [
    ["ctrl+w 5 H", "1/2/3/4 | 6 | 5", "56"],
    ["ctrl+w 5 x", "1/2/3/4 | 6 | 5", "56"],
    ["ctrl+w x", "1/2/3/4 | 6 | 5", "56"],
    ["ctrl+w 2 K", "1/6/2/3/4 | 5", "123456"],
  ] as const) {
    const ui = await open("1/2/3/4 | 5 | 6", { columns: 80, rows: 40 })
    assert.equal(onScreen(ui), "12346")
    press(ui, keys)
    quiet(ui)
    assert.deepEqual([line(ui), onScreen(ui), focused(ui)], [expected, shown, 6], keys)
  }
})

test("the same key again takes an exchange back, and so does the other rotation", async () => {
  const ui = await open("(1/2/3/4):40 | 5:12/6")
  press(ui, "g 5")
  const before = ui.screen()
  for (const [there, back] of [
    ["ctrl+w x", "ctrl+w x"],
    ["ctrl+w 6 x", "ctrl+w 6 x"],
    ["ctrl+w r", "ctrl+w R"],
  ] as const) {
    press(ui, there)
    assert.notEqual(ui.screen(), before, there)
    press(ui, back)
    assert.equal(ui.screen(), before, back)
  }
})

test("the places are there the next time, and none is written once they are back", async () => {
  const ui = await open(null)
  press(ui, "ctrl+w K")
  ui.app.detach()
  await ui.app.idle()
  const path = panelSizesPath(ui.services)
  assert.equal(ui.services.files.contents.get(path), '{"layout":"6/(1/2/3/4 | 5)"}\n')
  const next = await open(null, { services: ui.services })
  assert.equal(line(next), "6/(1/2/3/4 | 5)")
  press(next, "ctrl+w 5 J")
  assert.equal(line(next), "1/2/3/4 | 5/6")
  next.app.detach()
  await next.app.idle()
  assert.equal(next.services.files.contents.get(path), "{}\n")
})

test("whatever the keys and the size, the panels fill the screen and the focus is on it", async () => {
  // Always the same sequence: a failure can be run again.
  let seed = 23
  const next = (below: number) => {
    seed = (seed * 48271) % 2147483647
    return seed % below
  }
  for (const [columns, rows] of [
    [60, 16],
    [80, 24],
    [120, 30],
    [160, 50],
  ] as const) {
    const ui = await open(null, { columns, rows })
    for (let step = 0; step < 400; step++) {
      const count = next(2) === 0 ? "" : `${1 + next(6)} `
      const key = "HJKLxrRc=".charAt(next(9))
      const before = line(ui)
      press(ui, next(3) === 0 ? `g ${1 + next(6)}` : `ctrl+w ${key === "c" ? "" : count}${key}`)
      quiet(ui)
      const context = `${columns}x${rows}, step ${step}: ${key} with ${count} in ${before}`
      assertWhole(ui, context)
      assert.ok(onScreen(ui).includes(String(focused(ui))), context)
    }
    ui.update((state) => notify(state, "A sentence that is long. ".repeat(12), "error"))
    assert.ok(onScreen(ui).includes(String(focused(ui))))
  }
})

test("the help lists the keys", async () => {
  for (const [columns, rows] of [
    [80, 24],
    [160, 50],
  ] as const) {
    const ui = await open(null, { columns, rows })
    for (const [search, expected] of [
      ["far left", /Ctrl\+w H +put the panel far left, or left of another/],
      ["bottom,", /Ctrl\+w J +put the panel at the bottom, or below another/],
      ["at the top,", /Ctrl\+w K +put the panel at the top, or above another/],
      ["far right", /Ctrl\+w L +put the panel far right, or right of another/],
      ["exchange", /Ctrl\+w x +exchange the panel with the next, or a number/],
      ["column back", /Ctrl\+w R +rotate the panels of the row or column back/],
    ] as const) {
      ui.press("?", "/")
      ui.terminal.type(search)
      assert.match(ui.screen(), expected)
      ui.press("escape", "escape", "escape")
      quiet(ui)
    }
  }
})
