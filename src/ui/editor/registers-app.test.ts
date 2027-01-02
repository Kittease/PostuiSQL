// The registers in the app: their list, the clipboard, the suggestions, the other buffers and
// connections, the help and the keys that the user changed. What they do to a text is in
// registers.test.ts, and the editor of a value in value-editor.test.ts.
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

/** Types a command after `:`. */
function command(ui: UiTest, line: string): void {
  ui.press(":")
  ui.terminal.type(line)
  ui.press("enter")
}

/** The rows of the list that is open: the name, `lines` or `text`, and what is shown of it. */
function listed(ui: UiTest): string[][] {
  return Array.from(
    ui.screen().matchAll(/("[a-z0-9"+-]) +(lines|text) +(.*?) *│/g),
    ([, ...parts]) => parts,
  )
}

for (const size of [
  { columns: 80, rows: 24 },
  { columns: 160, rows: 50 },
]) {
  describe(`at ${size.columns}x${size.rows}`, () => {
    test(":registers lists what each one holds, and a key closes it", () => {
      const ui = openEditor("SELECT a,\n\tb\nFROM t;", size)
      ui.press('"', "q", "y", "w", "y", "j", '"', "+", "y", "y")
      command(ui, "registers")
      assert.match(ui.screen(), /─ Registers ─/)
      const rows = listed(ui)
      assert.deepEqual(
        rows.map(([name, kind]) => [name, kind]),
        [
          ['""', "lines"],
          ['"0', "lines"],
          ['"q', "text"],
          ['"+', "lines"],
        ],
      )
      assert.equal(rows[2]?.[2], "SELECT")
      assert.match(rows[1]?.[2] ?? "", /^SELECT a,.+b/)
      ui.press("escape")
      assert.doesNotMatch(ui.screen(), /─ Registers ─/)
      assert.equal(ui.app.state.mode, "normal")
    })

    test("a long text is cut to the box, and many registers scroll", () => {
      const ui = openEditor(`SELECT '${"漢字".repeat(200)}';`, size)
      for (const name of "abcdefghijklmnopqrstuvwxyz") {
        ui.press('"', name, "y", "y")
      }
      command(ui, "reg")
      for (const line of ui.terminal.screen()) {
        assert.ok(!line.includes('"a') || line.includes("…"), line)
      }
      assert.match(ui.screen(), /"a +lines/)
      if (size.rows === 24) {
        assert.doesNotMatch(ui.screen(), /"z +lines/)
        ui.press(...Array.from("j".repeat(13)))
      }
      assert.match(ui.screen(), /"z +lines/)
    })

    test("the name is shown while it is typed, and the message when it is empty", () => {
      const ui = openEditor("one", size)
      ui.press('"', "a", "2")
      assert.match(ui.terminal.screen().at(-2) ?? "", / "a2$/)
      ui.press("p")
      assert.match(ui.screen(), /The register "a is empty\./)
      assert.equal(textOf(ui), "one")
    })

    test("the help finds them by what they do", () => {
      const ui = openEditor("", size)
      ui.press("?", "/")
      for (const [words, line] of [
        ["use the register", /" +use the register a to z for the next key/],
        ["put a register", /Ctrl\+r +put a register in the text \(insert mode\)/],
        ["yanked and deleted", /:registers.+show what was yanked and deleted/],
      ] as const) {
        ui.terminal.type(words)
        assert.match(ui.screen(), line)
        ui.press("ctrl+u")
      }
    })
  })
}

describe(":registers", () => {
  test("shows the clipboard as it is now", () => {
    const ui = openEditor("one")
    ui.services.clipboard.text = "x\ny\n"
    command(ui, "reg")
    assert.deepEqual(listed(ui), [['"+', "lines", "x\\ny"]])
  })

  test("says when there is nothing to show", () => {
    const ui = openEditor("one")
    command(ui, "reg")
    assert.deepEqual(messages(ui), ["Every register is empty."])
  })

  test("says why the clipboard is not in the list", () => {
    const ui = openEditor("one two")
    ui.services.clipboard.unreadable = "Do this."
    ui.press('"', "a", "y", "w")
    command(ui, "reg")
    assert.deepEqual(
      listed(ui).map(([name]) => name),
      ['""', '"a'],
    )
    ui.press("escape")
    assert.match(ui.screen(), /The clipboard was not read\. Do this\./)
  })
})

test("Ctrl+r and a name insert a text, and open no suggestion", async () => {
  const ui = openEditor("SELECT ")
  ui.press('"', "s", "y", "w", "A")
  ui.press("ctrl+r")
  ui.press("s")
  await ui.settle()
  assert.equal(textOf(ui), "SELECT SELECT ")
  assert.equal(ui.app.state.completion.popup, null)
  assert.equal(ui.app.state.mode, "insert")
})

test('"+p puts what another program copied, or says what to do', () => {
  const ui = openEditor("ab")
  ui.services.clipboard.text = "x\r\ny"
  ui.press('"', "+", "p")
  assert.equal(textOf(ui), "ax\nyb")
  ui.services.clipboard.unreadable = "Paste with the keys of your terminal."
  ui.press('"', "+", "p")
  assert.match(ui.screen(), /The clipboard was not read\. Paste with the keys of your terminal\./)
  assert.equal(textOf(ui), "ax\nyb")
})

test("what is yanked with a name is not copied for other programs", async () => {
  const ui = openEditor("one two")
  ui.press('"', "a", "y", "w")
  await ui.settle()
  assert.equal(ui.services.clipboard.text, "")
  ui.press("y", "w")
  await ui.settle()
  assert.equal(ui.services.clipboard.text, "one ")
})

test("buffers and connections share the registers", async () => {
  const { ui, first, second } = await openTwoConnections()
  showText(second.state, "one two")
  second.redraw()
  ui.press('"', "a", "y", "w")
  showText(second.state, "", "other")
  second.redraw()
  ui.press('"', "a", "P")
  assert.equal(second.state.editor.vim.buffer.text, "one ")

  first.workspaces.show(first.id)
  showText(first.state, "")
  first.redraw()
  ui.press('"', "a", "P")
  assert.equal(first.state.editor.vim.buffer.text, "one ")
})

describe("with keys changed by the user", () => {
  test("they take other keys", (t) => {
    const keys = '[keys]\neditor.register = "Q"\neditor.insert-register = "ctrl+t"\n'
    const ui = openWith(t, keys, "one two")
    assert.deepEqual(ui.app.problems, [])
    ui.press("Q", "a", "y", "w", "Q", "a", "P", "i")
    ui.press("ctrl+t")
    ui.press("a", "escape")
    assert.equal(textOf(ui), "oneone  one two")
  })

  for (const [id, key, other] of [
    ["editor.bottom", '"', "editor.register"],
    ["editor.leave-insert", "ctrl+r", "editor.insert-register"],
  ] as const) {
    test(`${other} keeps its key when ${id} was given it, and a message says what to do`, (t) => {
      const ui = openWith(t, `[keys]\n${id} = '${key}'\n`, "one\ntwo")
      const [problem] = ui.app.problems
      assert.ok(problem?.message.includes(`these keys already run ${other}`), problem?.message)
      const free = openWith(t, `[keys]\n${other} = []\n${id} = '${key}'\n`, "one\ntwo")
      assert.deepEqual(free.app.problems, [])
    })
  }
})
