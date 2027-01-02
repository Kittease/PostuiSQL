// The macros in the app: what is drawn while one is recorded or played, what stops it, the other buffers
// and connections, the help and the keys that the user changed. What they do to a text is in
// macros.test.ts, and the editor of a value in value-editor.test.ts.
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
const hints = (ui: UiTest) => ui.terminal.screen().at(-1) ?? ""

/** A text, and a macro in `"a` that goes on over it until it is stopped. */
function openEndless(options?: UiTestOptions): UiTest {
  const ui = openEditor("ab", options)
  ui.update((state) => state.editor.vim.register.record("a", "ix\x1bu@a"))
  return ui
}

for (const size of [
  { columns: 80, rows: 24 },
  { columns: 160, rows: 50 },
]) {
  describe(`at ${size.columns}x${size.rows}`, () => {
    test("the panel says what is recorded, until q", () => {
      const ui = openEditor("one\ntwo\nthree", size)
      assert.doesNotMatch(ui.screen(), /recording/)
      ui.press("q", "a")
      assert.match(ui.screen(), /─ recording @a ─/)
      ui.press("A", ",", "escape", "j")
      assert.match(ui.screen(), /─ recording @a ─/)
      ui.press("q")
      assert.doesNotMatch(ui.screen(), /recording/)
      ui.press("2", "@", "a")
      assert.equal(textOf(ui), "one,\ntwo,\nthree,")
      assert.equal(ui.stops(), 0)
    })

    test("a long macro says that it is played and how to stop it", async () => {
      const ui = openEndless(size)
      ui.press("@", "a")
      assert.match(hints(ui), /⠋ Playing the macro "a · Ctrl\+c cancel/)
      ui.press("ctrl+c")
      await ui.settle()
      assert.doesNotMatch(hints(ui), /Playing/)
      assert.equal(vimOf(ui).playing, undefined)
      // It can stop after any of its keys: one undo takes back what it did.
      ui.press("u")
      assert.equal(textOf(ui), "ab")
      assert.equal(ui.stops(), 0)
    })

    test("the help finds them by what they do", () => {
      const ui = openEditor("", size)
      ui.press("?", "/")
      for (const [words, line] of [
        ["record a macro", /q +record a macro in a register, or end it/],
        ["play the macro", /@ +play the macro of a register \(@: again\)/],
      ] as const) {
        ui.terminal.type(words)
        assert.match(ui.screen(), line)
        ui.press("ctrl+u")
      }
    })
  })
}

describe("while a macro is played", () => {
  test("the keys do nothing, and the screen is drawn between its turns", async () => {
    const ui = openEndless()
    ui.press("@", "a")
    const drawn: string[] = []
    for (let turn = 0; turn < 3; turn++) {
      await new Promise((resolve) => {
        setTimeout(resolve, 5)
      })
      ui.press("x", ":", "q", "enter", "2")
      drawn.push(hints(ui))
    }
    assert.ok(
      drawn.every((line) => line.includes("Playing the macro")),
      drawn.join("\n"),
    )
    assert.equal(ui.app.state.focus, "sql")
    assert.equal(ui.stops(), 0)
    ui.press("ctrl+c")
    await ui.settle()
    ui.press("u")
    assert.equal(textOf(ui), "ab")
  })

  test("the mouse does nothing in the editor", async () => {
    const ui = openEndless()
    ui.press("@", "a")
    const place = ui.terminal.find("ab")
    assert.ok(place !== null)
    ui.terminal.click(place.x + 1, place.y)
    assert.equal(vimOf(ui).playing, "a")
    ui.press("ctrl+c")
    await ui.settle()
  })

  test("leaving the editor stops it", async () => {
    const ui = openEndless()
    ui.press("@", "a")
    ui.update((state) => focusPanel(state, "results"))
    assert.equal(vimOf(ui).playing, undefined)
    await ui.settle()
    assert.equal(ui.app.state.mode, "normal")
    assert.deepEqual(ui.app.state.busy, [])
  })

  test("one that never ends is stopped, with a message", async () => {
    const ui = openEditor("ab")
    ui.update((state) => state.editor.vim.register.record("a", "G0@a"))
    ui.press("@", "a")
    await ui.settle()
    assert.deepEqual(messages(ui), ["The macro stopped after 100,000 times."])
  })

  test("the mode on the screen is that of its end", async () => {
    const ui = openEditor("ab")
    ui.update((state) => state.editor.vim.register.record("a", `${"ix\x1b".repeat(3000)}A`))
    ui.press("@", "a")
    await ui.settle()
    assert.equal(ui.app.state.mode, "insert")
    ui.terminal.type("!")
    assert.match(textOf(ui), /^x{3000}ab!$/)
  })
})

test("a macro cannot run a statement, nor leave the editor", async () => {
  const ui = openEditor("SELECT 1;")
  await ui.settle()
  ui.press("q", "a", "l", "q")
  ui.update((state) => state.editor.vim.register.record("b", ":q\r"))
  ui.update((state) => state.editor.vim.register.record("c", "x\rx"))
  ui.press("@", "b")
  await ui.settle()
  assert.match(messages(ui).at(-1) ?? "", /The macro stopped at the key ":"/)
  ui.press("@", "c")
  await ui.settle()
  assert.equal(textOf(ui), "SLECT 1;")
  assert.equal(
    messages(ui).at(-1),
    'The macro stopped at the key "Enter": it can only use those of the editor.',
  )
  assert.equal(ui.stops(), 0)
})

test("q quits from another panel, and the editor says how it can", () => {
  const ui = openEditor("one")
  ui.press("ctrl+c")
  assert.match(messages(ui).at(-1) ?? "", /Nothing is running\. Type :q in normal mode to quit\./)
  ui.press("q", "escape")
  assert.equal(ui.stops(), 0)
  ui.update((state) => focusPanel(state, "results"))
  ui.press("ctrl+c")
  assert.match(messages(ui).at(-1) ?? "", /Press q to quit\./)
})

test("the buffers of a connection share what is recorded, and the connections do not", async () => {
  const { ui, first, second } = await openTwoConnections()
  showText(second.state, "abc")
  second.redraw()
  ui.press("q", "a", "x")
  showText(second.state, "def", "other")
  second.redraw()
  assert.match(ui.screen(), /recording @a/)
  ui.press("x", "q", "@", "a")
  assert.equal(second.state.editor.vim.buffer.text, "")

  first.workspaces.show(first.id)
  showText(first.state, "abcd")
  first.redraw()
  ui.press("@", "@")
  assert.equal(first.state.editor.vim.buffer.text, "abcd")
  ui.press("@", "a")
  assert.equal(first.state.editor.vim.buffer.text, "cd")
})

describe("with keys changed by the user", () => {
  test("they take other keys, and q quits again", (t) => {
    const ui = openWith(t, '[keys]\n"editor.record" = "Q"\n"editor.play" = "&"\n', "abcdef")
    assert.deepEqual(ui.app.problems, [])
    ui.press("q")
    assert.equal(ui.stops(), 1)
    ui.press("Q", "a", "x", "Q", "2", "&", "a", "&", "@")
    assert.equal(textOf(ui), "ef")
  })

  test("a key given to another action before is refused, with what to do", (t) => {
    const ui = openWith(t, "[keys]\n\"editor.undo\" = 'q'\n", "ab")
    const [problem] = ui.app.problems
    assert.ok(problem?.message.includes("these keys already run editor.record"), problem?.message)
    const free = openWith(t, '[keys]\n"editor.record" = []\n"editor.undo" = \'q\'\n', "ab")
    assert.deepEqual(free.app.problems, [])
    free.press("x", "q")
    assert.equal(textOf(free), "ab")
  })
})
