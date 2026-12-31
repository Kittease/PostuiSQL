// The search in the help, with the keys of the app.
import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { timeLimit } from "../../test/helpers/speed.ts"
import { openUiTest, shownTheme, type UiTest } from "../../test/helpers/ui.ts"
import { helpActions } from "./help.actions.ts"
import type { Action, Context } from "./keymap/keymap.ts"
import { listActions } from "./list.actions.ts"
import type { ActionSet, CommandSet } from "./panel.ts"

/** An action that does nothing. */
function action(id: string, description: string, context: Context, ...keys: string[]): Action {
  const bindings = keys.map((sequence) => ({ context, keys: sequence }))
  return { id, description, bindings, run: () => {} }
}

/** Stands in for the actions of the app, so that a new one changes no test of this file. */
const onlyActions: readonly ActionSet[] = [
  () => [
    action("panel.next", "go to the next panel", "global", "tab", "ctrl+w w"),
    action("app.quit", "quit", "global", "q"),
    action("grid.delete-row", "delete the row", "component:grid", "dd"),
    action("grid.new-row", "add a row", "component:grid", "o"),
    action("grid.follow", "follow the foreign key", "component:grid", "gd"),
    action("grid.page-down", "go half a page down", "component:grid", "ctrl+d", "pagedown"),
    action("editor.run", "run the statement", "component:editor", "enter"),
    // Enough to scroll on both screens.
    ...Array.from({ length: 26 }, (_, index) => {
      const letter = String.fromCharCode(97 + index)
      return action(`filler.${letter}`, `filler ${letter}`, "component:filler", `z${letter}`)
    }),
  ],
  // The keys that edit what is typed.
  listActions,
  helpActions,
]

const onlyCommands: readonly CommandSet[] = [
  () => [
    { name: "q", aliases: ["quit"], description: "leave", run: () => {} },
    { name: "theme", argument: "[name]", description: "change the colours", run: () => {} },
  ],
]

/** The lines inside the box of the help. */
function helpLines(ui: UiTest): string[] {
  const at = ui.terminal.find("╭─ Keys ")
  assert.ok(at, "The help is not open")
  const lines: string[] = []
  for (const line of ui.terminal.screen().slice(at.y + 1)) {
    if (line.charAt(at.x) !== "│") {
      break
    }
    lines.push(line.slice(at.x + 1, line.indexOf("│", at.x + 1)).trim())
  }
  return lines
}

/** The lines found, with one space between the keys and what they do. */
function found(ui: UiTest): string[] {
  return helpLines(ui)
    .slice(0, -1)
    .filter((line) => line !== "")
    .map((line) => line.replace(/ {2,}/, " "))
}

/** What the bottom border says. */
function note(ui: UiTest): string {
  return / ([^─]+) ─╯/.exec(ui.screen().slice(ui.screen().indexOf("╭─ Keys ")))?.[1] ?? ""
}

/** Looks for a text in place of the one before. */
function search(ui: UiTest, text: string): void {
  ui.press("ctrl+u")
  ui.terminal.type(text)
}

const hints = (ui: UiTest) => ui.terminal.screen().at(-1)?.trim() ?? ""

for (const [columns, rows] of [
  [80, 24],
  [160, 50],
] as const) {
  describe(`at ${columns}x${rows}`, () => {
    const open = () => {
      const ui = openUiTest({ columns, rows, onlyActions, onlyCommands })
      ui.press("?")
      return ui
    }

    test("descriptions, keys, ids, titles and commands are found, whatever the case", () => {
      const ui = open()
      ui.press("/")
      for (const [text, count, ...lines] of [
        ["foreign", "1 match", "Grid", "gd follow the foreign key"],
        ["FOREIGN", "1 match", "Grid", "gd follow the foreign key"],
        // By key, as it is shown or as the configuration names it.
        ["dd", "2 matches", "Grid", "dd delete the row", "o add a row"],
        ["gd", "1 match", "Grid", "gd follow the foreign key"],
        ["next ctrl+w w", "1 match", "Everywhere", "Tab or Ctrl+w w go to the next panel"],
        ["grid pagedown", "1 match", "Grid", "Ctrl+d or PgDn go half a page down"],
        // By id, which is not on the screen.
        ["editor.run", "1 match", "Editor", "Enter run the statement"],
        // By several words, in any order and any place.
        ["row del", "1 match", "Grid", "dd delete the row"],
        ["grid add", "1 match", "Grid", "o add a row"],
        ["everywhere quit", "1 match", "Everywhere", "q quit"],
        // By command, one that is typed or what it does.
        [":theme", "1 match", "Commands", ":theme [name] change the colours"],
        ["colours", "1 match", "Commands", ":theme [name] change the colours"],
        ["quit", "2 matches", "Everywhere", "q quit", "Commands", ":q or :quit leave"],
      ] as const) {
        search(ui, text)
        assert.deepEqual(found(ui), lines, text)
        assert.equal(helpLines(ui).at(-1), `/${text}`)
        assert.equal(note(ui), count, text)
      }
      search(ui, "ctrl+d")
      assert.ok(found(ui).includes("Ctrl+d or PgDn go half a page down"))
      assert.ok(found(ui).every((line) => /Ctrl\+d/.test(line) || !line.includes(" go ")))
    })

    test("the box stays in place, and the cursor is after what is typed", () => {
      const ui = open()
      const edges = () => {
        const at = ui.terminal.find("╭─ Keys ")
        return [at?.x, at?.y, helpLines(ui).length]
      }
      const before = edges()
      ui.press("/")
      assert.deepEqual(edges(), before)
      assert.equal(helpLines(ui).at(-1), "/")
      ui.terminal.type("foreign")
      assert.deepEqual(edges(), before)
      const line = ui.terminal.find("/foreign")
      const { cursor } = ui.terminal.frame
      assert.deepEqual([cursor?.x, cursor?.y], [(line?.x ?? 0) + 8, line?.y])
      assert.match(hints(ui), /Enter keep · Esc cancel$/)
    })

    test("Enter keeps what was found, then Escape shows everything and closes", () => {
      const ui = open()
      const whole = ui.screen()
      assert.match(hints(ui), /\/ search/)
      ui.press("/")
      ui.terminal.type("filler")
      ui.press("enter")
      assert.equal(ui.app.state.searching, null)
      assert.equal(ui.terminal.frame.cursor, null)
      assert.equal(helpLines(ui).at(-1), "/filler")
      assert.match(note(ui), /26 matches$/)
      assert.match(hints(ui), /^Esc show all · .*\/ search · \? close$/)
      // The keys of the list scroll what was found.
      ui.press("G")
      assert.equal(found(ui).at(-1), "zz filler z")
      // The search goes on from what was typed.
      ui.press("/")
      ui.terminal.type(" z z")
      ui.press("backspace", "backspace", "enter")
      assert.equal(helpLines(ui).at(-1), "/filler z")
      ui.press("escape")
      assert.equal(ui.screen(), whole)
      ui.press("escape")
      assert.equal(ui.app.state.help, null)
      assert.equal(ui.stops(), 0)
    })

    test("? and q close the help at once, and it opens whole again", () => {
      const ui = open()
      const whole = ui.screen()
      for (const close of ["?", "q"]) {
        ui.press("/")
        ui.terminal.type("row")
        ui.press("enter", close)
        assert.equal(ui.app.state.help, null)
        ui.press("?")
        assert.equal(ui.screen(), whole)
      }
      // While something is typed, they are text.
      ui.press("/", "?", "q")
      assert.equal(
        helpLines(ui)
          .at(-1)
          ?.replace(/ +no match$/, ""),
        "/?q",
      )
      assert.equal(ui.stops(), 0)
    })

    test("Escape while typing goes back to where the help was read", () => {
      const ui = open()
      ui.press("3", "j")
      const before = ui.screen()
      for (const leave of ["escape", "ctrl+c"]) {
        ui.press("/")
        ui.terminal.type("row")
        assert.equal(found(ui)[0], "Grid")
        ui.press(leave)
        assert.equal(ui.screen(), before)
      }
      ui.press("/")
      ui.terminal.type("ab")
      // The last one leaves the empty line.
      ui.press("backspace", "backspace", "backspace")
      assert.equal(ui.screen(), before)
      // Nothing to look for: there is nothing to keep.
      ui.press("/", "space", "enter")
      assert.equal(ui.screen(), before)
      ui.press("escape")
      assert.equal(ui.app.state.help, null)
    })

    test("a search without a match says so", () => {
      const ui = open()
      ui.press("/")
      ui.terminal.type("row xyz")
      const sentence = "No key or command matches. Erase some of the text to see more."
      assert.equal(helpLines(ui)[0], sentence)
      assert.match(helpLines(ui).at(-1) ?? "", /^\/row xyz +no match$/)
      assert.equal(note(ui), "no match")
      ui.press("j", "enter", "j", "G", "k")
      assert.equal(helpLines(ui)[0], sentence)
      ui.press("/", "ctrl+w")
      assert.equal(note(ui), "2 matches")
    })

    test("wide characters are typed, erased and cut whole", () => {
      const ui = open()
      ui.press("/")
      ui.terminal.type("漢字 é🎉")
      assert.match(helpLines(ui).at(-1) ?? "", /^\/漢字 é🎉 +no match$/)
      const line = ui.terminal.find("/漢字")
      assert.equal(ui.terminal.frame.cursor?.x, (line?.x ?? 0) + 1 + 4 + 1 + 1 + 2)
      ui.press("backspace", "backspace", "backspace", "backspace", "backspace")
      ui.terminal.type("gd")
      assert.deepEqual(found(ui), ["Grid", "gd follow the foreign key"])
      ui.press("ctrl+u")
      ui.terminal.type("漢".repeat(60))
      const screen = ui.terminal.screen()
      const row = screen.find((text) => text.includes("/漢")) ?? ""
      assert.match(row, /│ \/漢+ +no match │/)
      assert.ok(ui.terminal.find("│ /漢"))
    })

    test("what is typed is text, and other keys are answered next to the count", () => {
      const ui = open()
      const bottom = () =>
        ui
          .screen()
          .split("\n")
          .find((line) => /╰─.* match/.test(line)) ?? ""
      ui.press("x")
      assert.match(ui.screen(), /╰─ x does nothing here\. Esc closes\. ─/)
      ui.press("/")
      assert.doesNotMatch(ui.screen(), /does nothing here/)
      for (const key of "filler ?xq") {
        ui.terminal.type(key)
        assert.doesNotMatch(ui.screen(), /does nothing here/, key)
      }
      ui.press("ctrl+w", "backspace")
      ui.terminal.input("\x1b[200~ z\x1b[201~")
      assert.doesNotMatch(ui.screen(), /does nothing here/)
      // A key that types nothing, and a click. Escape does not close the help here.
      ui.press("tab")
      assert.match(bottom(), /╰─ Tab does nothing here\. Esc cancels\. ─+ .*26 matches ─╯/)
      ui.terminal.click(40, 12)
      assert.match(bottom(), /╰─ A click does nothing here\. Esc cancels\. ─+ .*26 matches ─╯/)
      ui.press("down")
      assert.doesNotMatch(ui.screen(), /does nothing here/)
      // Nor once it is kept, when it shows everything again.
      ui.press("enter", "x")
      assert.match(bottom(), /╰─ x does nothing here\. \? closes\. ─+ .*26 matches ─╯/)
      ui.press("escape")
      assert.doesNotMatch(ui.screen(), /does nothing here|\d match/)
      ui.press("x")
      assert.match(ui.screen(), /╰─ x does nothing here\. Esc closes\. ─/)
    })

    test("a paste is one search, on one line", () => {
      const ui = open()
      ui.press("/")
      ui.terminal.input("\x1b[200~delete\nthe  ROW\x1b[201~")
      assert.equal(helpLines(ui).at(-1), "/delete the ROW")
      assert.deepEqual(found(ui), ["Grid", "dd delete the row"])
    })
  })
}

test("arrows, pages and the wheel scroll what is found while typing", () => {
  const ui = openUiTest({ onlyActions, onlyCommands })
  ui.press("?", "/")
  ui.terminal.type("filler")
  const first = () => /^(\d+)-/.exec(note(ui))?.[1]
  assert.equal(note(ui), "1-17 of 27 · 26 matches")
  for (const [key, expected] of [
    ["down", "2"],
    ["up", "1"],
    ["pagedown", "9"],
    ["pageup", "1"],
  ] as const) {
    ui.press(key)
    assert.equal(first(), expected, key)
  }
  ui.terminal.wheel(40, 12, "down")
  assert.equal(first(), "4")
  // A click changes nothing.
  ui.terminal.click(40, 12)
  assert.equal(first(), "4")
  assert.equal(helpLines(ui).at(-1), "/filler")
  // What is found next is read from its start.
  ui.terminal.type(" ")
  assert.equal(first(), "1")
})

test("each word is highlighted wherever it is shown", () => {
  const ui = openUiTest({ onlyActions, onlyCommands })
  ui.press("?", "/")
  ui.terminal.type("grid DEL row")
  const marked = (row: number) =>
    Array.from({ length: 80 }, (_, x) => ui.terminal.cell(x, row))
      .filter(({ bg }) => bg === shownTheme.match)
      .map(({ text, fg }) => {
        assert.equal(fg, shownTheme.onAccent)
        return text
      })
      .join("")
  const title = ui.terminal.find("Grid")
  const line = ui.terminal.find("delete the row")
  assert.ok(title && line)
  assert.equal(marked(title.y), "Grid")
  assert.equal(marked(line.y), "delrow")
  // The rest keeps its colours.
  assert.equal(ui.terminal.cell(line.x + 3, line.y).fg, shownTheme.text)
  assert.equal(ui.terminal.cell(line.x + 3, line.y).bg, shownTheme.overlay)
})

for (const [columns, rows] of [
  [80, 24],
  [160, 50],
] as const) {
  test(`with every action, a key is answered within a frame at ${columns}x${rows}`, (t) => {
    const ui = openUiTest({ columns, rows })
    ui.press("?", "/")
    const times: number[] = []
    for (let round = 0; round < 10; round++) {
      for (const key of "delete r") {
        const start = performance.now()
        ui.terminal.type(key)
        times.push(performance.now() - start)
      }
      ui.press("ctrl+u")
    }
    // The median, so that a pause of the machine does not fail the test.
    const time = times.sort((a, b) => a - b)[times.length >> 1] ?? Number.POSITIVE_INFINITY
    t.diagnostic(`${time.toFixed(2)} ms from the key to the end of its frame`)
    assert.ok(time < timeLimit(8), `${time.toFixed(2)} ms`)
  })
}

test("on the narrowest screen, the answer to a key is cut and the count stays", () => {
  const ui = openUiTest({ columns: 60, rows: 16, onlyActions, onlyCommands })
  ui.press("?", "/")
  ui.terminal.type("filler")
  ui.press("ctrl+l")
  const line =
    ui
      .screen()
      .split("\n")
      .find((text) => text.includes("26 matches")) ?? ""
  assert.match(line, /╰─ Ctrl\+l does nothing.*… ?─* 1-\d+ of 27 · 26 matches ─╯/)
})

test("the search works over a panel that selects, and leaves its mode alone", () => {
  const ui = openUiTest()
  ui.update((state) => {
    state.mode = "visual"
    state.help = { offset: 0, ignored: "", query: "", left: 0 }
  })
  ui.press("/")
  ui.terminal.type("row del")
  assert.equal(helpLines(ui).at(-1), "/row del")
  ui.press("enter", "j", "escape", "escape")
  assert.equal(ui.app.state.help, null)
  assert.equal(ui.app.state.mode, "visual")
})
