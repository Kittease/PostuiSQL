// The marks in the app: their list, the capital ones that open their buffer, the connections, the help
// and the keys that the user changed. What they do to a text is in marks.test.ts, and the editor of a
// value in value-editor.test.ts.
import assert from "node:assert/strict"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, type TestContext, test } from "node:test"
import { openTwoConnections } from "../../../test/helpers/two-connections.ts"
import { openUiTest, type UiTest, type UiTestOptions } from "../../../test/helpers/ui.ts"
import { loadSettings, settingsFileName } from "../../config/settings.ts"
import { createFakeServices } from "../../core/fakes/index.ts"
import { focusPanel, openObject } from "../actions.ts"
import type { AppState } from "../state.ts"

/** Shows a text in the SQL panel, which takes the focus. */
function showText(state: AppState, sql: string, title = "scratch"): void {
  openObject(state, { kind: "query", title }, sql)
  focusPanel(state, "sql")
}

function openEditor(sql: string, options: UiTestOptions = {}): UiTest {
  const ui = openUiTest(options)
  ui.update((state) => showText(state, sql))
  return ui
}

/** Two buffers: a capital mark on the second line of `first`, then `second` on the screen. */
function openTwoBuffers(options?: UiTestOptions): UiTest {
  const ui = openEditor("one\ntwo\nthree", options)
  ui.press("j", "l", "m", "A", "g", "g")
  ui.update((state) => showText(state, "four\nfive", "second"))
  return ui
}

/** The same as `openEditor` with this content in the user's `config.toml`. */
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
const cursorOf = (ui: UiTest) => {
  const { line, column } = vimOf(ui).buffer.cursor
  return `${line + 1}:${column + 1}`
}
const messages = (ui: UiTest) => ui.app.state.notifications.map(({ message }) => message)

/** Types a command after `:`. */
function command(ui: UiTest, line: string): void {
  ui.press(":")
  ui.terminal.type(line)
  ui.press("enter")
}

/** The rows of the list that is open: the name, the place, and the text there. */
function listed(ui: UiTest): string[][] {
  return Array.from(
    ui.screen().matchAll(/│ *([a-zA-Z']) +(\d+:\d+) +(.*?) *│/g),
    ([, ...parts]) => parts,
  )
}

for (const size of [
  { columns: 80, rows: 24 },
  { columns: 160, rows: 50 },
]) {
  describe(`at ${size.columns}x${size.rows}`, () => {
    test(":marks lists them with their lines, and a key closes it", () => {
      const ui = openTwoBuffers(size)
      ui.press("m", "b", "j", "m", "B", "m", "a")
      command(ui, "marks")
      assert.match(ui.screen(), /─ Marks ─/)
      assert.deepEqual(listed(ui), [
        ["'", "1:1", "four"],
        ["a", "2:1", "five"],
        ["b", "1:1", "four"],
        ["A", "2:2", "scratch: two"],
        ["B", "2:1", "five"],
      ])
      ui.press("escape")
      assert.doesNotMatch(ui.screen(), /─ Marks ─/)
      assert.equal(ui.app.state.mode, "normal")
    })

    test("a long line is cut to the box, and many marks scroll", () => {
      const ui = openEditor(`SELECT '${"漢字".repeat(200)}';`, size)
      for (const name of "abcdefghijklmnopqrstuvwxyz") {
        ui.press("m", name)
      }
      command(ui, "marks")
      assert.match(ui.screen(), /a +1:1 +SELECT.*…/)
      if (size.rows === 24) {
        assert.doesNotMatch(ui.screen(), /z +1:1 +SELECT/)
        ui.press(...Array.from("j".repeat(20)))
      }
      assert.match(ui.screen(), /z +1:1 +SELECT/)
    })

    test("the keys are shown until the name comes, and the message when it is not set", () => {
      const ui = openEditor("one", size)
      ui.press("d", "'")
      assert.match(ui.terminal.screen().at(-2) ?? "", / d'$/)
      ui.press("x")
      assert.match(ui.screen(), /The mark "x" is not set in this buffer\./)
      assert.equal(textOf(ui), "one")
    })

    test("a capital one shows its buffer", () => {
      const ui = openTwoBuffers(size)
      assert.match(ui.screen(), /five/)
      ui.press("`", "A")
      assert.match(ui.screen(), /three/)
      assert.doesNotMatch(ui.screen(), /five/)
      assert.equal(cursorOf(ui), "2:2")
      assert.equal(ui.app.state.focus, "sql")
    })

    test("the help finds them by what they do", () => {
      const ui = openEditor("", size)
      ui.press("?", "/")
      for (const [words, line] of [
        ["mark this place", /m +mark this place with a letter/],
        ["line of a mark", /' +go to the line of a mark/],
        ["exact place", /` +go to the exact place of a mark/],
        ["show the marks", /:marks.+show the marks of the editor/],
      ] as const) {
        ui.terminal.type(words)
        assert.match(ui.screen(), line)
        ui.press("ctrl+u")
      }
    })
  })
}

describe("a capital mark", () => {
  test("goes to the first character of its line, and Ctrl+o comes back", () => {
    const ui = openTwoBuffers()
    ui.press("j", "'", "A")
    assert.equal(textOf(ui), "one\ntwo\nthree")
    assert.equal(cursorOf(ui), "2:1")
    ui.press("'", "'")
    assert.equal(cursorOf(ui), "1:1")
    ui.press("ctrl+o")
    assert.equal(textOf(ui), "four\nfive")
    assert.equal(cursorOf(ui), "2:1")
  })

  test("after an operator, it must be in this buffer", () => {
    const ui = openTwoBuffers()
    ui.press("d", "'", "A")
    assert.equal(textOf(ui), "four\nfive")
    assert.deepEqual(messages(ui), ['The mark "A" is not set in this buffer.'])
  })

  test("is in one buffer only", () => {
    const ui = openTwoBuffers()
    ui.press("m", "A", "j", "'", "A")
    assert.equal(textOf(ui), "four\nfive")
    assert.equal(cursorOf(ui), "1:1")
  })

  test("goes with the buffer that is closed", async () => {
    const ui = openTwoBuffers()
    ui.press("'", "A")
    command(ui, "bd")
    await ui.settle()
    assert.equal(textOf(ui), "four\nfive")
    ui.press("'", "A")
    assert.deepEqual(messages(ui), ['The mark "A" is not set.'])
    assert.equal(textOf(ui), "four\nfive")
  })

  test("a macro goes on in its buffer, and each one has its undo", async () => {
    const ui = openTwoBuffers()
    ui.press("q", "a", "x", "`", "A", "x", "q")
    await ui.settle()
    assert.equal(textOf(ui), "one\nto\nthree")
    ui.press("@", "a")
    await ui.settle()
    assert.equal(textOf(ui), "one\n\nthree")
    ui.press("ctrl+o")
    assert.equal(textOf(ui), "our\nfive")
  })

  test("a long macro that changes buffers ends in the one on the screen", async () => {
    const ui = openTwoBuffers()
    ui.update((state) => state.editor.vim.register.record("b", `\`A${"ix\x1b".repeat(3000)}A!`))
    ui.press("@", "b")
    await ui.settle()
    assert.match(textOf(ui), /^one\ntx{3000}wo!\nthree$/)
    assert.equal(ui.app.state.busy.length, 0)
  })

  test("Ctrl+c stops a macro that went to another buffer", async () => {
    const ui = openTwoBuffers()
    ui.update((state) => state.editor.vim.register.record("b", "`Aix\x1bu@b"))
    ui.press("@", "b")
    assert.equal(vimOf(ui).playing, "b")
    ui.press("ctrl+c")
    await ui.settle()
    assert.equal(vimOf(ui).playing, undefined)
    assert.deepEqual(ui.app.state.busy, [])
  })
})

test("the connections do not share their capital marks", async () => {
  const { ui, first, second } = await openTwoConnections()
  showText(second.state, "abc")
  second.redraw()
  ui.press("m", "A")
  first.workspaces.show(first.id)
  showText(first.state, "def")
  first.redraw()
  ui.press("'", "A")
  assert.equal(first.state.editor.vim.buffer.text, "def")
  assert.equal(first.state.notifications.at(-1)?.message, 'The mark "A" is not set.')
})

test("a macro that went to another buffer stops when its connection goes behind", async () => {
  const { ui, first, second } = await openTwoConnections()
  showText(second.state, "one")
  const start = second.state.editor.vim
  second.redraw()
  ui.press("m", "A")
  showText(second.state, "two", "second")
  second.state.editor.vim.register.record("b", "`Aix\x1bu@b")
  second.redraw()
  ui.press("@", "b")
  assert.equal(second.state.editor.vim, start)
  assert.equal(start.playing, "b")
  first.workspaces.show(first.id)
  assert.equal(start.playing, undefined)
  await ui.settle()
  assert.deepEqual(second.state.busy, [])
  assert.equal(second.state.mode, "normal")
})

describe("with keys changed by the user", () => {
  test("they take other keys", (t) => {
    const ui = openWith(
      t,
      '[keys]\n"editor.mark" = "M"\n"editor.go-to-mark" = "&"\n"editor.go-to-mark-line" = "#"\n',
      "abc\ndef",
    )
    assert.deepEqual(ui.app.problems, [])
    ui.press("l", "M", "a", "j", "&", "a")
    assert.equal(cursorOf(ui), "1:2")
    ui.press("j", "d", "#", "a")
    assert.equal(textOf(ui), "")
  })

  test("a key given to another action before is refused, with what to do", (t) => {
    const ui = openWith(t, "[keys]\n\"editor.undo\" = 'm'\n", "ab")
    const [problem] = ui.app.problems
    assert.ok(problem?.message.includes("these keys already run editor.mark"), problem?.message)
    const free = openWith(t, '[keys]\n"editor.mark" = []\n"editor.undo" = \'m\'\n', "ab")
    assert.deepEqual(free.app.problems, [])
    free.press("x", "m")
    assert.equal(textOf(free), "ab")
  })
})
