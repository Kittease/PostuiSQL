// What the terminals send for the keys that they do not all send alike, and what these keys do.
// docs/terminals.md says how the bytes of each terminal were found.
import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { openUiTest, type UiTest } from "../../test/helpers/ui.ts"
import { focusPanel } from "./actions.ts"

/** The bytes of the keys, in the three forms that terminals use. */
const forms = {
  "control characters": {
    left: "\b",
    down: "\n",
    up: "\v",
    right: "\f",
    previous: "\x1b[Z",
    suggest: "\0",
  },
  "the kitty protocol": {
    left: "\x1b[104;5u",
    down: "\x1b[106;5u",
    up: "\x1b[107;5u",
    right: "\x1b[108;5u",
    previous: "\x1b[9;2u",
    suggest: "\x1b[32;5u",
  },
  "the form of xterm": {
    left: "\x1b[27;5;104~",
    down: "\x1b[27;5;106~",
    up: "\x1b[27;5;107~",
    right: "\x1b[27;5;108~",
    previous: "\x1b[27;2;9~",
    suggest: "\x1b[27;5;32~",
  },
} as const

/** Types a word that suggestions exist for, and closes them. */
function typeWord(ui: UiTest): void {
  ui.update((state) => focusPanel(state, "sql"))
  ui.press("i")
  ui.terminal.type("sel")
  ui.press("escape")
  assert.doesNotMatch(ui.screen(), /SELECT/)
}

for (const [name, keys] of Object.entries(forms)) {
  describe(`keys sent as ${name}`, () => {
    test("Ctrl+h, j, k and l move between panels", async () => {
      const ui = openUiTest()
      await ui.settle()
      ui.update((state) => focusPanel(state, "sql"))
      const visited = [keys.down, keys.up, keys.left, keys.right].map((bytes) => {
        ui.terminal.input(bytes)
        return ui.app.state.focus
      })
      assert.deepEqual(visited, ["results", "sql", "profiles", "sql"])
    })

    test("Shift+Tab goes to the previous panel", async () => {
      const ui = openUiTest()
      await ui.settle()
      ui.terminal.input(keys.previous)
      assert.equal(ui.app.state.focus, "results")
    })

    test("Ctrl+Space suggests names", async () => {
      const ui = openUiTest()
      await ui.settle()
      typeWord(ui)
      ui.terminal.input(keys.suggest)
      assert.match(ui.screen(), /SELECT/)
    })
  })
}

describe("keys for a terminal that keeps the usual ones, or does not tell them apart", () => {
  test("Ctrl+w then a letter moves between panels", async () => {
    const ui = openUiTest()
    await ui.settle()
    ui.update((state) => focusPanel(state, "sql"))
    const visited = ["j", "k", "h", "l", "W", "w"].map((letter) => {
      ui.terminal.input("\x17")
      ui.terminal.input(letter)
      return ui.app.state.focus
    })
    assert.deepEqual(visited, ["results", "sql", "profiles", "sql", "queries", "sql"])
  })

  test("Ctrl+n suggests names, then goes to the next one", async () => {
    const ui = openUiTest()
    await ui.settle()
    typeWord(ui)
    ui.terminal.input("\x0e")
    assert.match(ui.screen(), /SELECT/)
    const { text } = ui.app.state.editor.vim.buffer
    ui.terminal.input("\x0e")
    assert.match(ui.screen(), /SELECT/)
    assert.equal(ui.app.state.editor.vim.buffer.text, text)
  })
})
