// `.`, `~` and `J` in the app: what is drawn, the suggestions, the other buffers, the help and the keys
// that the user changed. What they do to a text is in repeat.test.ts.
import assert from "node:assert/strict"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, type TestContext, test } from "node:test"
import { openUiTest, type UiTest, type UiTestOptions } from "../../../test/helpers/ui.ts"
import { loadSettings, settingsFileName } from "../../config/settings.ts"
import { createFakeServices } from "../../core/fakes/index.ts"
import { focusPanel, openObject } from "../actions.ts"

/** Shows a text in the SQL panel, which takes the focus. */
function openText(ui: UiTest, sql: string, title = "scratch"): void {
  ui.update((state) => {
    openObject(state, { kind: "query", title }, sql)
    focusPanel(state, "sql")
  })
}

function openEditor(sql: string, options: UiTestOptions = {}): UiTest {
  const ui = openUiTest(options)
  openText(ui, sql)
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
const messages = (ui: UiTest) => ui.app.state.notifications.map(({ message }) => message)

for (const size of [
  { columns: 80, rows: 24 },
  { columns: 160, rows: 50 },
]) {
  describe(`at ${size.columns}x${size.rows}`, () => {
    test("a change is drawn again on another line, and its count is shown before", () => {
      const ui = openEditor("SELECT a, b\nFROM t;\nSELECT c, d, e\nFROM u;", size)
      ui.press("w", "c", "w")
      // No name is suggested for it, so Escape leaves insert mode at once.
      ui.terminal.type("zzz")
      ui.press("escape", "2", "j", "0", "w", "3")
      assert.match(ui.screen(), /SELECT zzz, b/)
      assert.match(ui.screen(), /SELECT c, d, e/)
      assert.match(ui.terminal.screen().at(-2) ?? "", / 3$/)
      ui.press(".")
      assert.match(ui.screen(), /SELECT zzz, e/)
      assert.doesNotMatch(ui.terminal.screen().at(-2) ?? "", / 3$/)
      assert.equal(ui.app.state.mode, "normal")
      ui.press("u")
      assert.match(ui.screen(), /SELECT c, d, e/)
      assert.match(ui.screen(), /SELECT zzz, b/)
    })

    test("the view follows lines that are longer or more than the panel", () => {
      const ui = openEditor("first", size)
      ui.press("o")
      ui.terminal.type("line")
      ui.press("escape", "2", "0", "0", ".")
      assert.equal(vimOf(ui).buffer.cursor.line, 201)
      assert.match(ui.screen(), /line/)
      assert.doesNotMatch(ui.screen(), /first/)
      ui.press("2", "0", "2", "J", "~", ".")
      assert.match(ui.screen(), /line/)
    })

    test("the help finds them by what they do", () => {
      const ui = openEditor("", size)
      ui.press("?", "/")
      for (const [words, line] of [
        ["repeat last change", /\. +repeat the last change/],
        ["capital", /~ +swap small and capital letters/],
        ["editor.join-lines", /J +join the line with the next one/],
      ] as const) {
        ui.terminal.type(words)
        assert.match(ui.screen(), line)
        ui.press("ctrl+u")
      }
    })
  })
}

test("a suggestion that was accepted is repeated whole, and no list opens", async () => {
  const ui = openEditor("a\nb")
  ui.press("A", " ")
  ui.terminal.type("sel")
  await ui.settle()
  ui.press("tab", " ", "1", "escape", "j", ".")
  assert.equal(textOf(ui), "a SELECT 1\nb SELECT 1")
  assert.equal(ui.app.state.completion.popup, null)
})

test("a change of one buffer is repeated in another", () => {
  const ui = openEditor("one two")
  ui.press("d", "w")
  openText(ui, "three four", "other")
  ui.press(".")
  assert.equal(textOf(ui), "four")
  ui.press("u")
  assert.equal(textOf(ui), "three four")
})

test("without a change before, a message says so", () => {
  const ui = openEditor("one")
  ui.press(".")
  assert.deepEqual(messages(ui), ["There is no change to repeat yet."])
  assert.equal(textOf(ui), "one")
})

test("going to another panel ends what was typed, which can be repeated", () => {
  const ui = openEditor("")
  ui.press("i")
  ui.terminal.type("ab")
  ui.update((state) => focusPanel(state, "schema"))
  ui.update((state) => focusPanel(state, "sql"))
  ui.press("$", ".")
  assert.equal(textOf(ui), "aabb")
})

describe("with keys changed by the user", () => {
  test("they take other keys", (t) => {
    const keys =
      '[keys]\neditor.repeat = "Q"\neditor.toggle-case = "J"\neditor.join-lines = "g j"\n'
    const ui = openWith(t, keys, "one\ntwo")
    assert.deepEqual(ui.app.problems, [])
    ui.press("J", "Q", "g", "j")
    assert.equal(textOf(ui), "ONe two")
  })

  test("a changed command is repeated as it was typed", (t) => {
    const keys = '[keys]\neditor.mark = []\neditor.delete = "s"\neditor.word-forward = "m"\n'
    const ui = openWith(t, keys, "a b c")
    assert.deepEqual(ui.app.problems, [])
    ui.press("s", "m", ".")
    assert.equal(textOf(ui), "c")
  })

  test("a command that was given one of their keys says what to do", (t) => {
    const ui = openWith(t, '[keys]\neditor.bottom = "J"\n', "one\ntwo")
    const [problem] = ui.app.problems
    assert.match(problem?.message ?? "", /these keys already run editor\.join-lines/)
    const free = openWith(t, '[keys]\neditor.join-lines = []\neditor.bottom = "J"\n', "one\ntwo")
    assert.deepEqual(free.app.problems, [])
    free.press("J")
    assert.equal(vimOf(free).buffer.cursor.line, 1)
  })
})
