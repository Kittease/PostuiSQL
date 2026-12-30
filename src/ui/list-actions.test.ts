// The list in the app, in the panel of profiles. What the keys do to any list is tested in
// `components/list.test.ts`.
import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { openUiTest, type UiTest } from "../../test/helpers/ui.ts"
import { darkTheme } from "./theme.ts"

/** The background of the row of a profile, which is the same from the first column to the last. */
function background(ui: UiTest, name: string) {
  const at = ui.terminal.find(name)
  assert.ok(at, `${name} is not on the screen`)
  const line = ui.terminal.screen()[at.y] ?? ""
  const start = line.lastIndexOf("│", at.x) + 2
  const end = line.indexOf("│", at.x) - 2
  const colors = new Set<unknown>()
  for (let x = start; x <= end; x++) {
    colors.add(ui.terminal.cell(x, at.y).bg)
  }
  assert.equal(colors.size, 1, `${name} is painted in ${[...colors].join(", ")}`)
  return [...colors][0]
}

for (const [columns, rows] of [
  [80, 24],
  [160, 50],
] as const) {
  describe(`at ${columns}x${rows}`, () => {
    test("the cursor moves in the panel with the focus, and stays visible without it", async () => {
      const ui = openUiTest({ columns, rows })
      await ui.settle()
      const { cursor, selection, background: plain } = darkTheme
      assert.equal(background(ui, "shop-local"), cursor)
      ui.press("j")
      assert.equal(background(ui, "shop-local"), plain)
      assert.equal(background(ui, "shop-staging"), cursor)
      ui.press("g", "6", "j")
      if (rows === 50) {
        assert.equal(background(ui, "shop-staging"), selection)
      }
      ui.press("g", "1", "G")
      assert.equal(background(ui, "shop-prod"), cursor)
    })

    test("a search is typed at the bottom of the panel", async () => {
      const ui = openUiTest({ columns, rows })
      await ui.settle()
      ui.press("/", "p", "r")
      assert.match(ui.screen(), /\n│ \/pr +││/)
      assert.match(ui.screen(), /\n +COMMAND /)
      assert.match(ui.screen(), /\n Enter stay on the match · Esc cancel$/)
      const at = ui.terminal.find("/pr")
      assert.ok(at)
      assert.deepEqual(ui.terminal.frame.cursor, { x: at.x + 3, y: at.y })
      ui.press("enter")
      assert.match(ui.screen(), /\n +NORMAL /)
      assert.doesNotMatch(ui.screen(), /\/pr/)
      const match = ui.terminal.find("prod")
      assert.ok(match)
      assert.equal(ui.terminal.cell(match.x, match.y).bg, darkTheme.match)
      assert.equal(ui.terminal.cell(match.x + 2, match.y).bg, darkTheme.cursor)
      ui.press("/", "z", "z")
      assert.match(ui.screen(), /\/zz +no match │/)
      ui.press("enter")
      assert.match(ui.screen(), /Nothing in this list matches "zz"\.\n/)
    })

    test("the cursor of the list stays in view when the screen is resized", async () => {
      const ui = openUiTest({ columns, rows })
      await ui.settle()
      ui.press("G")
      for (const [width, height] of [
        [60, 16],
        [160, 50],
        [80, 16],
        [columns, rows],
      ] as const) {
        ui.terminal.resize(width, height)
        assert.equal(background(ui, "shop-prod"), darkTheme.cursor, `${width}x${height}`)
      }
    })
  })
}

test("while a search is typed, no other key works", async () => {
  const ui = openUiTest()
  await ui.settle()
  ui.press("/", "q", "?", "2", "+", ":", "tab", "ctrl+l", "ctrl+d")
  const { state } = ui.app
  assert.equal(state.profiles.list.search.pattern, "q?2+:")
  assert.equal(ui.stops(), 0)
  assert.equal(state.help, null)
  assert.equal(state.zoomed, false)
  assert.equal(state.focus, "profiles")
  ui.press("escape", "tab")
  assert.equal(state.focus, "schema")
})

test("Ctrl+c cancels a search, and not the app", async () => {
  const ui = openUiTest()
  await ui.settle()
  ui.press("/", "p", "ctrl+c")
  assert.equal(ui.app.state.searching, null)
  assert.equal(ui.app.state.profiles.list.search.pattern, "")
  assert.equal(ui.stops(), 0)
})

test("a panel without a list ignores the keys of lists", () => {
  const ui = openUiTest()
  ui.press("g", "6", "/", "j", "n")
  assert.equal(ui.app.state.mode, "normal")
  assert.equal(ui.app.state.searching, null)
  assert.deepEqual(ui.app.state.notifications, [])
})
