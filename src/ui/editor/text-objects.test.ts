// The text objects in the app: what they draw, their place in the help, and keys that the user changed.
// What each of them covers is in objects.test.ts.
import assert from "node:assert/strict"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, type TestContext, test } from "node:test"
import {
  openUiTest,
  shownTheme,
  type UiTest,
  type UiTestOptions,
} from "../../../test/helpers/ui.ts"
import { loadSettings, settingsFileName } from "../../config/settings.ts"
import { createFakeServices } from "../../core/fakes/index.ts"
import { focusPanel, openObject } from "../actions.ts"

/** Opens the app with the focus on the SQL panel, which holds `sql`. */
function openEditor(sql: string, options: UiTestOptions = {}): UiTest {
  const ui = openUiTest(options)
  ui.update((state) => {
    openObject(state, { kind: "query", title: "scratch" }, sql)
    focusPanel(state, "sql")
  })
  return ui
}

/** The same with this content in the user's `config.toml`. */
function openWith(t: TestContext, toml: string, sql: string): UiTest {
  const user = mkdtempSync(join(tmpdir(), "postuisql-"))
  t.after(() => rmSync(user, { recursive: true, force: true }))
  writeFileSync(join(user, settingsFileName), toml)
  const services = createFakeServices()
  services.config.loadedSettings = loadSettings({ user, repo: undefined })
  return openEditor(sql, { services })
}

const vimOf = (ui: UiTest) => ui.app.state.editor.vim
const textOf = (ui: UiTest) => vimOf(ui).buffer.text

/** The text drawn on the background of a selection, one line for each row that has some. */
function selectedOnScreen(ui: UiTest, { columns, rows }: { columns: number; rows: number }) {
  const lines: string[] = []
  for (let y = 0; y < rows; y++) {
    let line = ""
    for (let x = 0; x < columns; x++) {
      const { text, bg } = ui.terminal.cell(x, y)
      line += bg === shownTheme.selection ? text : ""
    }
    if (line !== "") {
      lines.push(line.trimEnd())
    }
  }
  return lines
}

for (const size of [
  { columns: 80, rows: 24 },
  { columns: 160, rows: 50 },
]) {
  describe(`at ${size.columns}x${size.rows}`, () => {
    test("what an object selects is drawn as selected, and grows when it is typed again", () => {
      const ui = openEditor("SELECT f(a, g(b + 1))\nFROM t;\nSELECT 2;", size)
      ui.press("f", "b")
      for (const [keys, expected] of [
        ["v i (", ["b + 1"]],
        ["a (", ["(b + 1)"]],
        ["i (", ["a, g(b + 1)"]],
        ["escape g g v i s", ["SELECT f(a, g(b + 1))", "FROM t"]],
      ] as const) {
        ui.press(...keys.split(" "))
        const lines = selectedOnScreen(ui, size)
        // The cursor, at the end, has colours of its own.
        assert.equal(vimOf(ui).mode, "visual")
        assert.ok(lines.length === expected.length, lines.join("\n"))
        for (const [index, line] of expected.entries()) {
          assert.ok([line, line.slice(0, -1)].includes(lines[index] ?? ""), `${keys}: ${lines}`)
        }
      }
    })

    test("the keys typed so far are on the screen", () => {
      const ui = openEditor("one two three", size)
      ui.press("d", "2", "i")
      assert.match(ui.screen(), /d2i/)
      ui.press("w")
      assert.doesNotMatch(ui.screen(), /d2i/)
      assert.equal(textOf(ui), "two three")
    })

    test("the view follows an object that is longer than the panel", () => {
      const lines = Array.from({ length: 200 }, (_, line) => `line ${line}`)
      const ui = openEditor(lines.join("\n"), size)
      ui.press("v", "i", "p")
      assert.equal(vimOf(ui).buffer.cursor.line, 199)
      assert.match(ui.screen(), /line 199/)
    })

    test("the help finds them by what they are and by their keys", () => {
      const ui = openEditor("", size)
      ui.press("?", "/")
      for (const [words, line] of [
        ["statement semicolon", /as +the statement with its semicolon/],
        ["blank one", /ip +the lines up to a blank one/],
        ["editor.inner-braces", /i\{.*iB +what is in \{ \}/],
      ] as const) {
        ui.terminal.type(words)
        assert.match(ui.screen(), line)
        ui.press("ctrl+u")
      }
    })
  })
}

describe("with keys changed by the user", () => {
  test("an object takes other keys, after an operator and in visual mode", (t) => {
    const ui = openWith(t, '[keys]\neditor.mark = []\neditor.inner-word = "m"\n', "one two")
    assert.deepEqual(ui.app.problems, [])
    ui.press("d", "m")
    assert.equal(textOf(ui), " two")
    ui.press("$", "v", "m", "d")
    assert.equal(textOf(ui), " ")
    ui.press("u", "0", "w", "d", "i", "w")
    assert.equal(textOf(ui), " two")
  })

  test("a motion keeps the i or the a it was given, and the others still work", (t) => {
    const ui = openWith(t, '[keys]\neditor.right = "i"\neditor.insert = "s"\n', "one two")
    assert.deepEqual(ui.app.problems, [])
    ui.press("i", "i")
    assert.deepEqual(vimOf(ui).buffer.cursor, { line: 0, column: 2 })
    ui.press("v", "i", "escape")
    assert.deepEqual(vimOf(ui).buffer.cursor, { line: 0, column: 3 })
    ui.press("0", "d", "i")
    assert.equal(textOf(ui), "ne two")
    ui.press("d", "a", "w")
    assert.equal(textOf(ui), "two")
  })
})
