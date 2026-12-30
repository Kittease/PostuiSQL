import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { openUiTest, type UiTest } from "../../../test/helpers/ui.ts"
import { notify } from "../actions.ts"
import { confirm } from "../components/dialog.ts"
import { shellCommands } from "../shell.commands.ts"
import { darkTheme } from "../theme.ts"

/** The last line and the column of the cursor in it, after the margin of one column. */
const bottom = (ui: UiTest) => (ui.terminal.screen().at(-1) ?? "").slice(1).trimEnd()
const status = (ui: UiTest) => ui.terminal.screen().at(-2) ?? ""
const cursor = (ui: UiTest) => (ui.terminal.frame.cursor?.x ?? 0) - 1

/** Types a line after `:` and runs it. */
function run(ui: UiTest, line: string): void {
  ui.press(":")
  ui.terminal.type(line)
  ui.press("enter")
}

/** Adds a command that keeps what it is given. */
function record(ui: UiTest, name: string, argument?: string): string[] {
  const calls: string[] = []
  const description = `do ${name}`
  const call = (given: string) => {
    calls.push(given)
  }
  ui.app.commands.register(
    argument === undefined
      ? { name, description, run: call }
      : { name, argument, description, run: call },
  )
  return calls
}

for (const [columns, rows] of [
  [80, 24],
  [160, 50],
] as const) {
  describe(`at ${columns}x${rows}`, () => {
    test(": opens the command line in place of the hints, and Escape puts them back", async () => {
      const ui = openUiTest({ columns, rows })
      await ui.settle()
      const before = ui.screen()
      ui.press(":")
      assert.equal(bottom(ui), ":")
      assert.match(status(ui), /^ +COMMAND /)
      assert.deepEqual(ui.terminal.frame.cursor, { x: 2, y: rows - 1, shape: "bar" })
      ui.terminal.type("q? 漢")
      assert.equal(bottom(ui), ":q? 漢")
      assert.equal(cursor(ui), 6)
      ui.press("escape")
      assert.equal(ui.screen(), before)
      assert.equal(ui.stops(), 0)
    })

    test("an unknown command shows an error and leaves normal mode as it was", () => {
      const ui = openUiTest({ columns, rows })
      run(ui, "nope 1 2")
      assert.match(
        status(ui),
        /^ +NORMAL .* {2}:nope is not a command\. Type :help to list them\.$/,
      )
      assert.equal(ui.app.state.notifications.at(0)?.level, "error")
      assert.equal(ui.app.state.mode, "normal")
      ui.press("tab")
      assert.equal(ui.app.state.focus, "schema")
      ui.press("escape")
      assert.deepEqual(ui.app.state.notifications, [])
    })
  })
}

test("a command gets all that follows its name, and the line is closed when it runs", () => {
  const ui = openUiTest()
  const calls = record(ui, "where", "<cond>")
  let open = true
  ui.app.commands.register({
    name: "look",
    description: "look",
    run: () => {
      open = ui.app.state.commandLine.typed !== null
    },
  })
  run(ui, "where note = 'a  b'  ")
  run(ui, "look")
  assert.deepEqual(calls, ["note = 'a  b'"])
  assert.equal(open, false)
})

test("a wrong argument is refused before the command runs", () => {
  const ui = openUiTest()
  const alone = record(ui, "alone")
  const needy = record(ui, "needy", "<name>")
  run(ui, "alone now")
  assert.match(status(ui), /:alone takes nothing after it\. Type :alone alone\.$/)
  ui.press("escape")
  run(ui, "needy")
  assert.match(status(ui), /:needy needs more\. Type :needy <name>\.$/)
  assert.deepEqual([alone, needy], [[], []])
})

test("what a command needs is shown after its name, until it is typed", () => {
  const ui = openUiTest()
  ui.press(":")
  for (const [typed, line] of [
    ["them", ":them"],
    ["e", ":theme <name>"],
    [" ", ":theme <name>"],
    ["d", ":theme d"],
  ] as const) {
    ui.terminal.type(typed)
    assert.equal(bottom(ui), line)
  }
  ui.press("backspace")
  const at = ui.terminal.find("<name>")
  assert.ok(at)
  assert.equal(ui.terminal.cell(at.x, at.y).fg, darkTheme.muted)
  assert.equal(cursor(ui), at.x - 1)
})

test("an empty line does nothing", () => {
  const ui = openUiTest()
  run(ui, "")
  run(ui, "  ")
  assert.deepEqual(ui.app.state.notifications, [])
  assert.deepEqual(ui.app.state.commandLine, { typed: null, history: [] })
})

describe("editing", () => {
  test("works inside the line, as in a shell", () => {
    const ui = openUiTest()
    ui.press(":")
    ui.terminal.type("where total > 10")
    ui.press("ctrl+w", "2", "0", "ctrl+a", "x", "delete", "right", "backspace")
    assert.equal(bottom(ui), ":xere total > 20")
    assert.equal(cursor(ui), 2)
    ui.press("end", "ctrl+u")
    assert.equal(bottom(ui), ":")
  })

  test("Backspace erases a whole character, and leaves an empty line", () => {
    const ui = openUiTest()
    ui.press(":", "a")
    ui.terminal.input("e\u0301")
    ui.press("backspace")
    assert.equal(bottom(ui), ":a")
    ui.press("home", "backspace")
    assert.equal(bottom(ui), ":a")
    ui.press("end", "backspace")
    assert.equal(bottom(ui), ":")
    ui.press("backspace")
    assert.equal(ui.app.state.commandLine.typed, null)
  })

  test("a paste is one line and does not run", () => {
    const ui = openUiTest()
    ui.press(":")
    ui.terminal.input("\x1b[200~theme\r\nlight\n\x1b[201~")
    assert.equal(bottom(ui), ":theme light")
    ui.press("enter")
    assert.notEqual(ui.app.state.theme.background, darkTheme.background)
  })

  test("the cursor stays in view in a line longer than the screen", () => {
    const ui = openUiTest()
    ui.press(":")
    ui.terminal.type("0123456789".repeat(12))
    assert.match(bottom(ui), /6789$/)
    assert.equal(cursor(ui), 77)
    ui.press("home")
    assert.match(bottom(ui), /^:0123/)
    assert.equal(cursor(ui), 1)
  })
})

describe("history", () => {
  test("recalls the earlier commands of the session, and then what was being typed", () => {
    const ui = openUiTest()
    const calls = record(ui, "say", "<word>")
    run(ui, "say one")
    run(ui, "nope")
    run(ui, "say two")
    run(ui, "say two")
    ui.press(":", "s")
    for (const [key, line] of [
      ["up", ":say two"],
      ["up", ":nope"],
      ["ctrl+p", ":say one"],
      ["up", ":say one"],
      ["down", ":nope"],
      ["ctrl+n", ":say two"],
      ["down", ":s"],
      ["down", ":s"],
    ] as const) {
      ui.press(key)
      assert.equal(bottom(ui), line, key)
    }
    ui.press("up", "up", "up", "enter")
    assert.deepEqual(calls, ["one", "two", "two", "one"])
  })

  test("a cancelled line is not kept, and a corrected one does not change the old one", () => {
    const ui = openUiTest()
    run(ui, "thme light")
    ui.press(":", "x", "escape", ":", "up", "home", "right", "right", "e", "enter")
    assert.deepEqual(ui.app.state.commandLine.history, ["thme light", "theme light"])
    assert.notEqual(ui.app.state.theme.background, darkTheme.background)
  })
})

describe("Tab", () => {
  /** Only these names and those of the shell, whatever commands the features add. */
  function openWithNames(): UiTest {
    const ui = openUiTest({ onlyCommands: [shellCommands] })
    for (const name of ["export", "explain", "format"]) {
      record(ui, name, "[x]")
    }
    ui.press(":")
    return ui
  }

  test("cycles through the names that match, both ways", () => {
    const ui = openWithNames()
    ui.press("e", "x")
    for (const [key, name] of [
      ["tab", "explain"],
      ["tab", "export"],
      ["tab", "explain"],
      ["shift+tab", "export"],
      ["shift+tab", "explain"],
    ] as const) {
      ui.press(key)
      assert.equal(bottom(ui), `:${name} [x]`, key)
      assert.equal(cursor(ui), 1 + name.length)
    }
    assert.equal(ui.app.state.focus, "profiles")
  })

  test("starts with the last name with Shift+Tab, and with every name on an empty line", () => {
    const ui = openWithNames()
    ui.press("shift+tab")
    assert.equal(bottom(ui), ":theme <name>")
    ui.press("tab")
    assert.equal(bottom(ui), ":explain [x]")
  })

  test("skips the name that is already typed", () => {
    const ui = openWithNames()
    ui.press("q", "tab")
    assert.equal(bottom(ui), ":q!")
    ui.press("tab")
    assert.equal(bottom(ui), ":q")
  })

  test("starts again from the text once it is edited", () => {
    const ui = openWithNames()
    ui.press("e", "tab", "backspace", "backspace", "backspace", "backspace", "backspace")
    ui.press("backspace", "f", "tab")
    assert.equal(bottom(ui), ":ef")
    ui.press("ctrl+u", "f", "tab")
    assert.equal(bottom(ui), ":format [x]")
  })

  test("does nothing without a match, nor after the name", () => {
    const ui = openWithNames()
    ui.press("z", "tab")
    assert.equal(bottom(ui), ":z")
    ui.press("ctrl+u")
    ui.terminal.type("theme d")
    ui.press("tab")
    assert.equal(bottom(ui), ":theme d")
    assert.equal(ui.app.state.focus, "profiles")
  })
})

test("while a command is typed, no other key works", () => {
  const ui = openUiTest()
  ui.press(":", "q", "?", "2", "+", "[", ":", "ctrl+l", "ctrl+o", "pagedown")
  const { state } = ui.app
  assert.equal(state.commandLine.typed?.text, "q?2+[:")
  assert.equal(ui.stops(), 0)
  assert.equal(state.help, null)
  assert.equal(state.zoomed, false)
  assert.equal(state.focus, "profiles")
  ui.press("ctrl+c")
  assert.equal(state.commandLine.typed, null)
  assert.deepEqual(state.notifications, [])
})

test("the editor opens it from normal and visual mode, and keeps its mode", () => {
  const ui = openUiTest()
  const calls = record(ui, "note")
  ui.press("g", "5", "i", ":", "a", "escape")
  assert.equal(ui.app.state.editor.vim.buffer.text, ":a")
  ui.press("v")
  run(ui, "note")
  assert.equal(ui.app.state.mode, "visual")
  assert.match(status(ui), /^ +VISUAL /)
  ui.press("escape")
  run(ui, "note")
  assert.equal(ui.app.state.mode, "normal")
  assert.equal(calls.length, 2)
  assert.equal(ui.app.state.editor.vim.buffer.text, ":a")
})

test("a dialog opened meanwhile goes first, and the line is there after it", async () => {
  const ui = openUiTest()
  await ui.settle()
  ui.press(":", "t", "h")
  let sure = false
  ui.app.run(async () => {
    sure = await confirm(ui.app, { title: "Leave", message: "Are you sure?" })
  })
  await ui.settle()
  assert.match(bottom(ui), /y yes/)
  ui.press("x", "y")
  await ui.settle()
  assert.ok(sure)
  assert.equal(bottom(ui), ":th")
  ui.press("e")
  assert.equal(bottom(ui), ":the")
})

test("a message stays in the status line while a command is typed", () => {
  const ui = openUiTest()
  ui.update((state) => notify(state, "Copied."))
  ui.press(":", "x")
  assert.match(status(ui), /COMMAND .* {2}Copied\.$/)
})
