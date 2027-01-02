import assert from "node:assert/strict"
import { describe, test } from "node:test"
import type { Color } from "tui"
import { timeLimit } from "../../../test/helpers/speed.ts"
import {
  openUiTest,
  shownTheme,
  type UiTest,
  type UiTestOptions,
} from "../../../test/helpers/ui.ts"
import { createFakeServices } from "../../core/fakes/index.ts"
import { themeNames } from "../../core/index.ts"
import { focusPanel, openObject, toggleZoom } from "../actions.ts"
import { modeOf } from "../focus.ts"
import { panels } from "../panels/index.ts"
import { themes } from "../theme.ts"
import { isModified } from "./editor.ts"
import { gutterColumns, scrolledTo } from "./view.ts"

// Update the snapshots with: node --test --test-update-snapshots src/ui/editor/view.test.ts
const asText = { serializers: [(value: string) => value] }

const statement = [
  "SELECT o.id, count(*) AS items, 'paid' AS status -- one row per order",
  "FROM public.orders o",
  "JOIN public.order_items i ON i.order_id = o.id",
  "WHERE o.total > 100.5 AND o.created_at >= :since",
  "GROUP BY o.id",
  "ORDER BY items DESC;",
].join("\n")

/** Opens the app with the focus on the SQL panel, which holds `sql`. */
function openEditor(sql: string, options: UiTestOptions = {}): UiTest {
  const ui = openUiTest(options)
  ui.update((state) => {
    openObject(state, { kind: "query", title: "scratch" }, sql)
    focusPanel(state, "sql")
  })
  return ui
}

function textOf(ui: UiTest): string {
  return ui.app.state.editor.vim.buffer.text
}

/** The top left corner of the content of the SQL panel. */
function origin(ui: UiTest): { x: number; y: number } {
  const at = ui.terminal.find("─ 5 SQL")
  assert.ok(at, "The SQL panel is not on the screen")
  return { x: at.x + 1, y: at.y + 1 }
}

/** The rows of the SQL panel, without its border. */
function rowsOf(ui: UiTest): string[] {
  const { x, y } = origin(ui)
  const rows: string[] = []
  for (const line of ui.terminal.screen().slice(y)) {
    if (line.charAt(x - 2) !== "│") {
      break
    }
    rows.push(line.slice(x, line.lastIndexOf("│")).trimEnd())
  }
  return rows
}

/** The numbers of the gutter, from the top. */
function numbers(ui: UiTest): string[] {
  return rowsOf(ui).flatMap((row) => /^ *\d+/.exec(row) ?? [])
}

/** The cell drawn at a column of the text, on a row of the panel. */
function textCell(ui: UiTest, row: number, column: number) {
  const { x, y } = origin(ui)
  const gutter = gutterColumns(ui.app.state.editor.vim.buffer.lines.length)
  return ui.terminal.cell(x + gutter + column, y + row)
}

/** Sends what a terminal sends when the user pastes. */
function paste(ui: UiTest, text: string): void {
  ui.terminal.input(`\x1b[200~${text}\x1b[201~`)
}

for (const [columns, rows] of [
  [80, 24],
  [160, 50],
] as const) {
  describe(`at ${columns}x${rows}`, () => {
    test("the numbers are relative to the line of the cursor, and follow it", (t) => {
      const ui = openEditor(statement, { columns, rows })
      t.assert.snapshot(ui.screen(), asText)
      assert.deepEqual(numbers(ui), ["1", "  1", "  2", "  3", "  4", "  5"])
      // The number read in the gutter is the count that reaches the line.
      ui.press("3", "j")
      t.assert.snapshot(ui.screen(), asText)
      assert.deepEqual(numbers(ui), ["  3", "  2", "  1", "4", "  1", "  2"])
      ui.press("G")
      assert.deepEqual(numbers(ui), ["  5", "  4", "  3", "  2", "  1", "6"])
    })

    test("a line wider than the panel scrolls with the cursor", (t) => {
      const wide = `SELECT ${Array.from({ length: 60 }, (_, index) => `column_${index}`).join(", ")}`
      const ui = openEditor(`${wide}\nFROM t`, { columns, rows })
      const start = rowsOf(ui)
      assert.match(start[0] ?? "", /^1 {3}SELECT column_0, /)
      ui.press("$")
      const [first = "", second = ""] = rowsOf(ui)
      assert.match(first, /^1 {3}.*column_59$/)
      assert.doesNotMatch(first, /SELECT/)
      assert.equal(second, "  1")
      t.assert.snapshot(ui.screen(), asText)
      // The cursor is on the last character, at the right edge.
      const { x } = origin(ui)
      const { cursor } = ui.terminal.frame
      assert.equal(ui.terminal.cell(cursor?.x ?? 0, cursor?.y ?? 0).text, "9")
      assert.equal(cursor?.x, x + first.length - 1)
      ui.press("j")
      assert.deepEqual(
        rowsOf(ui),
        start.with(0, start[0]?.replace("1  ", "  1") ?? "").with(1, "2   FROM t"),
      )
      ui.press("k", "0")
      assert.deepEqual(rowsOf(ui), start)
    })
  })
}

describe("scrolling", () => {
  const view = { columns: 10, rows: 4 }
  const at = (line: number, cell: number, width = 1) => ({ line, cell, width })
  for (const [name, from, cursor, expected] of [
    ["stays when the cursor is in view", [3, 5], at(4, 9), [3, 5]],
    ["goes down just enough", [0, 0], at(4, 0), [1, 0]],
    ["goes up just enough", [9, 0], at(7, 0), [7, 0]],
    ["goes right just enough", [0, 0], at(0, 10), [0, 1]],
    ["shows both halves of a wide character", [0, 0], at(0, 9, 2), [0, 1]],
    ["shows what is before the cursor when it goes left", [0, 30], at(0, 20), [0, 15]],
    ["goes back to the start for a short line", [0, 30], at(0, 4), [0, 0]],
    ["leaves no empty rows below the text", [18, 0], at(18, 0), [16, 0]],
  ] as const) {
    test(name, () => {
      const [top, left] = from
      const scroll = scrolledTo({ top, left }, cursor, view, 20)
      assert.deepEqual([scroll.top, scroll.left], expected)
    })
  }

  test("the cursor stays in view when the text or the panel changes size", () => {
    const lines = Array.from({ length: 1_200 }, (_, index) => `SELECT ${index + 1};`)
    const ui = openEditor(lines.join("\n"))
    const cursorRow = () => {
      const { cursor } = ui.terminal.frame
      return rowsOf(ui)[(cursor?.y ?? 0) - origin(ui).y] ?? ""
    }
    assert.match(cursorRow(), /^1 {4}SELECT 1;$/)
    for (const [keys, expected] of [
      ["G", 1200],
      ["6 0 0 G", 600],
      ["5 0 k", 550],
      ["g g", 1],
      ["1 2 0 0 G", 1200],
    ] as const) {
      ui.press(...keys.split(" "))
      // The gutter has room for the four digits of the last line.
      assert.equal(cursorRow(), `${String(expected).padEnd(4)} SELECT ${expected};`)
      ui.terminal.resize(60, 16)
      assert.match(cursorRow(), new RegExp(`SELECT ${expected};$`))
      ui.update(toggleZoom)
      assert.match(cursorRow(), new RegExp(`SELECT ${expected};$`))
      ui.update(toggleZoom)
      ui.terminal.resize(80, 24)
    }
    ui.press("d", "g", "g")
    assert.equal(textOf(ui), "")
    assert.deepEqual(numbers(ui), ["1"])
  })

  test("wide characters are never cut in two", () => {
    const ui = openEditor("漢".repeat(60))
    ui.press("$")
    const { cursor } = ui.terminal.frame
    const { x, y } = origin(ui)
    const right = (ui.terminal.screen()[y] ?? "").length
    assert.equal(ui.terminal.cell(cursor?.x ?? 0, y).text, "漢")
    assert.ok((cursor?.x ?? 0) > x && right > 0)
    // Scrolled by an odd number of cells, the first cell of the text would show half of one.
    ui.press("i", "a")
    const [row = ""] = rowsOf(ui)
    assert.match(row, /^1 {3} ?漢+a漢$/)
  })
})

for (const [columns, rows] of [
  [80, 24],
  [160, 50],
] as const) {
  describe(`scrolling by lines at ${columns}x${rows}`, () => {
    const count = 300
    const long = Array.from({ length: count }, (_, index) => `SELECT ${index + 1};`).join("\n")
    const down = ["ctrl+x", "ctrl+e"]

    /** The first line of the text in view, the line of the cursor, and the lines of the view. */
    function place(ui: UiTest): { top: number; line: number; height: number } {
      const { scroll, vim } = ui.app.state.editor
      const drawn = rowsOf(ui)
      assert.match(drawn[0] ?? "", new RegExp(` SELECT ${scroll.top + 1};$`))
      return { top: scroll.top, line: vim.buffer.cursor.line, height: drawn.length }
    }

    test("the cursor stays on its line while it is in view", () => {
      const ui = openEditor(long, { columns, rows })
      ui.press("4", "j", ...down)
      const { height } = place(ui)
      assert.deepEqual(place(ui), { top: 1, line: 4, height })
      ui.press("3", ...down)
      assert.deepEqual(place(ui), { top: 4, line: 4, height })
      ui.press(...down)
      assert.deepEqual(place(ui), { top: 5, line: 5, height })
      ui.press("2", "ctrl+y")
      assert.deepEqual(place(ui), { top: 3, line: 5, height })
      ui.press("ctrl+y")
      assert.deepEqual(place(ui), { top: 2, line: 5, height })
    })

    test("it stops at both ends of the text", () => {
      const ui = openEditor(long, { columns, rows })
      const { height } = place(ui)
      ui.press("ctrl+y")
      assert.deepEqual(place(ui), { top: 0, line: 0, height })
      ui.press("9", "9", "9", ...down)
      const lowest = count - height
      assert.deepEqual(place(ui), { top: lowest, line: lowest, height })
      ui.press(...down)
      assert.deepEqual(place(ui), { top: lowest, line: lowest, height })
      ui.press("G", "ctrl+y")
      assert.deepEqual(place(ui), { top: lowest - 1, line: count - 2, height })
      ui.press("9", "9", "9", "ctrl+y")
      assert.deepEqual(place(ui), { top: 0, line: height - 1, height })
      assert.equal(textOf(ui), long)
    })

    test("a text that fits in the view does not scroll", () => {
      const ui = openEditor("one\ntwo", { columns, rows })
      const before = ui.screen()
      ui.press("5", ...down, "ctrl+y")
      assert.equal(ui.screen(), before)
    })
  })
}

test("scrolling keeps the column across shorter lines, the selection and the insertion", () => {
  const text = Array.from({ length: 60 }, (_, index) => (index % 2 === 0 ? "a long line" : ""))
  const ui = openEditor(text.join("\n"))
  const { vim } = ui.app.state.editor
  ui.press("5", "l", "ctrl+x", "ctrl+e")
  assert.deepEqual(vim.buffer.cursor, { line: 1, column: 0 })
  ui.press("ctrl+x", "ctrl+e")
  assert.deepEqual(vim.buffer.cursor, { line: 2, column: 5 })
  ui.press("v", "2", "ctrl+x", "ctrl+e")
  assert.deepEqual(vim.buffer.selection?.start, { line: 2, column: 5 })
  assert.equal(vim.buffer.cursor.line, 4)
  ui.press("escape", "i", "x", "ctrl+y", "y")
  assert.equal(ui.app.state.mode, "insert")
  assert.equal(vim.buffer.lines[4], "a lonxyg line")
  // The cursor did not move, so it is one insertion.
  ui.press("escape", "u")
  assert.equal(textOf(ui), text.join("\n"))
})

for (const [columns, rows] of [
  [80, 24],
  [160, 50],
] as const) {
  test(`r replaces characters at ${columns}x${rows}, and one u brings them back`, () => {
    const ui = openEditor("SELECT 1;\nFROM t", { columns, rows })
    const text = textOf(ui)
    const first = () => rowsOf(ui)[0]
    ui.press("3", "r")
    assert.match(ui.terminal.screen().at(-2) ?? "", / 3r$/)
    ui.press("x")
    assert.equal(first(), "1   xxxECT 1;")
    assert.doesNotMatch(ui.terminal.screen().at(-2) ?? "", /3r/)
    ui.press("u")
    assert.equal(first(), "1   SELECT 1;")
    ui.press("v", "$", "j", "r")
    ui.terminal.type("-")
    assert.equal(textOf(ui), "---------\n------")
    assert.equal(ui.app.state.mode, "normal")
    ui.press("u")
    assert.equal(textOf(ui), text)
    // Neither key runs the statement or quits.
    ui.press("r", "enter", "u", "r", "q")
    assert.equal(textOf(ui), text.replace("S", "q"))
    assert.equal(ui.stops(), 0)
  })
}

describe("pairs", () => {
  test("what is typed is closed, with the cursor inside", () => {
    const ui = openEditor("")
    ui.press("i")
    ui.terminal.type("count(")
    const { x, y } = origin(ui)
    assert.equal(rowsOf(ui)[0], "1   count()")
    assert.deepEqual([ui.terminal.frame.cursor?.x, ui.terminal.frame.cursor?.y], [x + 10, y])
    ui.terminal.type(")")
    assert.equal(textOf(ui), "count()")
    assert.equal(ui.terminal.frame.cursor?.x, x + 11)
    paste(ui, "('")
    assert.equal(textOf(ui), "count()('")
  })

  test(":set editor.auto_pairs false applies at once to the text that is open", () => {
    const ui = openEditor("")
    ui.press(":")
    ui.terminal.type("set editor.auto_pairs false")
    ui.press("enter", "i")
    ui.terminal.type("f('")
    assert.equal(textOf(ui), "f('")
  })
})

describe("the cursor", () => {
  test("has the shape of the mode, and the status line its name", () => {
    const ui = openEditor("one two")
    const look = () => [
      ui.terminal.frame.cursor?.shape,
      ui.terminal.screen().at(-2)?.trim().split(" ")[0],
    ]
    assert.deepEqual(look(), ["block", "NORMAL"])
    ui.press("i")
    assert.deepEqual(look(), ["bar", "INSERT"])
    ui.press("escape", "v")
    assert.deepEqual(look(), ["block", "VISUAL"])
    ui.press("escape", "/")
    assert.deepEqual(look(), ["bar", "COMMAND"])
    ui.press("escape")
    assert.deepEqual(look(), ["block", "NORMAL"])
  })

  test("is after the last character in insert mode, and only shown with the focus", () => {
    const ui = openEditor("é漢")
    ui.press("A")
    const { x, y } = origin(ui)
    const { cursor } = ui.terminal.frame
    assert.deepEqual([cursor?.x, cursor?.y], [x + 4 + 3, y])
    ui.press("escape", "g", "6")
    assert.equal(ui.terminal.frame.cursor, null)
  })

  test("its line is marked only with the focus", () => {
    const ui = openEditor("one\ntwo")
    assert.equal(textCell(ui, 0, 20).bg, shownTheme.currentRow)
    assert.equal(textCell(ui, 1, 20).bg, shownTheme.background)
    ui.press("j")
    assert.equal(textCell(ui, 0, 20).bg, shownTheme.background)
    assert.equal(textCell(ui, 1, 20).bg, shownTheme.currentRow)
    ui.press("g", "1")
    assert.equal(textCell(ui, 1, 20).bg, shownTheme.background)
  })
})

describe("pasting in insert mode", () => {
  test("a statement of several lines arrives intact and is one undo step", () => {
    const pasted = `${statement}\n\n  -- d2w q :q! 5j\n\tSELECT 'é漢👩‍💻';\n`
    const ui = openEditor("SELECT 1;")
    ui.press("G", "o")
    paste(ui, pasted.replaceAll("\n", "\r\n"))
    assert.equal(textOf(ui), `SELECT 1;\n${pasted}`)
    assert.equal(ui.app.state.mode, "insert")
    ui.press("escape", "u")
    assert.equal(textOf(ui), "SELECT 1;")
    ui.press("ctrl+r")
    assert.equal(textOf(ui), `SELECT 1;\n${pasted}`)
    assert.equal(ui.stops(), 0)
  })

  test("in normal mode, a paste is not read as commands", () => {
    const ui = openEditor("SELECT 1;")
    paste(ui, "ddq")
    assert.equal(textOf(ui), "SELECT 1;")
    assert.equal(ui.stops(), 0)
  })
})

for (const name of themeNames) {
  test(`in the ${name} theme, the colours of the text come from its tokens`, () => {
    const theme = themes[name]
    const ui = openEditor("-- note\nSELECT sum(x), 'a', 12, :since FROM t", { theme: name })
    const first = rowsOf(ui)[0] ?? ""
    const second = rowsOf(ui)[1] ?? ""
    const { syntax } = theme
    for (const [row, line, text, color] of [
      [0, first, "note", syntax.comment],
      [1, second, "SELECT", syntax.keyword],
      [1, second, "sum", syntax.function],
      [1, second, "x", theme.text],
      [1, second, "'a'", syntax.string],
      [1, second, "12", syntax.number],
      [1, second, ":since", syntax.parameter],
      [1, second, "FROM", syntax.keyword],
    ] as const satisfies readonly (readonly [number, string, string, Color])[]) {
      const start = line.indexOf(text) - 4
      for (let column = start; column < start + text.length; column++) {
        assert.equal(textCell(ui, row, column).fg, color, `${text}, column ${column}`)
      }
    }
  })

  test(`in the ${name} theme, the selection and the matches are visible`, () => {
    const theme = themes[name]
    const ui = openEditor("-- one two\n\none", { theme: name })
    const backgrounds = (row: number, count: number) =>
      Array.from({ length: count }, (_, column) => textCell(ui, row, column).bg)
    ui.press("w", "v", "j", "j")
    assert.deepEqual(new Set(backgrounds(0, 3)), new Set([theme.background]))
    assert.deepEqual(new Set(backgrounds(0, 11).slice(3)), new Set([theme.selection]))
    assert.deepEqual(backgrounds(1, 2), [theme.selection, theme.background])
    for (let column = 3; column < 10; column++) {
      const { text, fg, bg } = textCell(ui, 0, column)
      assert.ok(text === " " || fg !== bg, `column ${column}`)
    }
    ui.press("escape", "/", "o", "n", "e")
    assert.deepEqual(backgrounds(0, 7), [
      ...[0, 1, 2].map(() => theme.background),
      ...[3, 4, 5].map(() => theme.match),
      theme.background,
    ])
    assert.equal(textCell(ui, 0, 3).fg, theme.onAccent)
  })
}

describe("searching", () => {
  test("the pattern is typed on the last line, with the cursor", () => {
    const ui = openEditor("one two")
    ui.press("/", "t", "w")
    assert.equal(ui.terminal.screen().at(-1), " /tw")
    assert.deepEqual([ui.terminal.frame.cursor?.x, ui.terminal.frame.cursor?.y], [4, 23])
    ui.terminal.type("漢".repeat(60))
    const last = ui.terminal.screen().at(-1) ?? ""
    assert.match(last, /^ 漢+$/)
    assert.ok((ui.terminal.frame.cursor?.x ?? 80) < 80)
    ui.press("escape")
    assert.match(ui.terminal.screen().at(-1) ?? "", /help$/)
  })

  test("a pattern that is nowhere is reported in the status line", () => {
    const ui = openEditor("one two")
    ui.press("/", "x", "enter")
    assert.match(ui.terminal.screen().at(-2) ?? "", /"x" was not found\.$/)
  })
})

describe("the title", () => {
  test("names what is open and says when the text was changed", () => {
    const ui = openEditor("SELECT 1;")
    assert.match(ui.screen(), /5 SQL · scratch ─/)
    ui.press("x")
    assert.match(ui.screen(), /5 SQL · scratch \[\+\] ─/)
    ui.press("u")
    assert.match(ui.screen(), /5 SQL · scratch ─/)
  })

  test("a text is not changed any more once it is saved", () => {
    const ui = openEditor("SELECT 1;")
    ui.press("x")
    const { editor } = ui.app.state
    assert.equal(isModified(editor), true)
    editor.saved = editor.vim.buffer.lines
    assert.equal(isModified(editor), false)
    ui.press("u")
    assert.equal(isModified(editor), true)
  })
})

describe("keys", () => {
  test("those the editor does not use go to the app, with their count", () => {
    const ui = openEditor("one\ntwo\nthree")
    const { state } = ui.app
    ui.press("g", "2")
    assert.equal(state.focus, "schema")
    ui.press("g", "5", "ctrl+w")
    assert.match(ui.terminal.screen().at(-2) ?? "", /ctrl\+w$/)
    // The second key of a sequence of the app is not a motion of the editor.
    ui.press("j")
    assert.equal(state.focus, "results")
    ui.press("g", "5", "2", "tab")
    assert.equal(state.focus, "profiles")
    ui.press("g", "5", "?")
    assert.notEqual(state.help, null)
    ui.press("j", "escape", "g", "1", "q")
    assert.equal(ui.stops(), 1)
    assert.deepEqual(state.editor.vim.buffer.cursor, { line: 0, column: 0 })
  })

  for (const [columns, rows] of [
    [80, 24],
    [160, 50],
  ] as const) {
    test(`a list and the editor each keep their own keys at ${columns}x${rows}`, async () => {
      const ui = openEditor("stone\nprod\nstone", { columns, rows })
      await ui.settle()
      const { state } = ui.app
      const place = () => [state.profiles.list.cursor, state.editor.vim.buffer.cursor.line]
      const last = () => ui.terminal.screen().at(-1)?.trim() ?? ""
      assert.deepEqual(place(), [0, 0])
      ui.press("j")
      assert.match(last(), /^Enter run · i insert/)
      assert.deepEqual(place(), [0, 1])
      ui.press("g", "1", "/", "s", "t")
      assert.equal(modeOf(state, panels), "command")
      ui.press("enter")
      assert.equal(modeOf(state, panels), "normal")
      assert.match(last(), /^Enter open/)
      assert.deepEqual(place(), [1, 1])
      // The search of the list is not the one that the editor repeats.
      ui.press("g", "5", "/", "p", "r")
      assert.equal(last(), "/pr")
      assert.equal(state.searching, null)
      ui.press("enter", "k", "n")
      assert.deepEqual(place(), [1, 1])
      ui.press("i", "/", "j")
      assert.equal(textOf(ui), "stone\n/jprod\nstone")
      assert.deepEqual(place(), [1, 1])
    })
  }

  test("the letters of the app are text in insert mode", () => {
    const ui = openEditor("")
    ui.press("i")
    ui.terminal.type("q?+[g1 :")
    // The bracket is closed.
    assert.equal(textOf(ui), "q?+[g1 :]")
    assert.equal(ui.stops(), 0)
  })

  test("the keys typed so far are in the status line, until they are dropped", () => {
    const ui = openEditor("one two")
    const status = () => ui.terminal.screen().at(-2) ?? ""
    ui.press("2", "d", "3")
    assert.match(status(), / 2d3$/)
    ui.press("escape")
    assert.match(status(), /not connected › scratch$/)
    ui.press("5", "g")
    assert.match(status(), / 5g$/)
    ui.press("x")
    assert.match(status(), /not connected › scratch$/)
  })

  test("the keys of a command can be changed while the editor is open", () => {
    const ui = openEditor("one two")
    const { keymap } = ui.app
    keymap.unbind("editor.delete-character")
    keymap.bind("editor.delete-character", { context: "component:editor", keys: "Q" })
    ui.press("x")
    assert.equal(textOf(ui), "one two")
    ui.press("Q")
    assert.equal(textOf(ui), "ne two")
  })

  test("leaving the panel ends the insertion", () => {
    const ui = openEditor("")
    ui.press("i", "a")
    ui.update((state) => focusPanel(state, "results"))
    assert.equal(ui.app.state.mode, "normal")
    assert.match(ui.screen(), /NORMAL/)
    ui.press("g", "5", "u")
    assert.equal(textOf(ui), "")
  })
})

test("a yank goes to the clipboard, and to the next text that is opened", async () => {
  const ui = openEditor("one\ntwo")
  ui.press("y", "y")
  await ui.settle()
  assert.equal(ui.services.clipboard.text, "one\n")
  ui.update((state) => openObject(state, { kind: "query", title: "other" }, "three"))
  ui.press("p")
  assert.equal(textOf(ui), "three\none")
})

test("a clipboard that fails is reported", async () => {
  const services = createFakeServices()
  services.clipboard.failNext(new Error("pbcopy was not found."))
  const ui = openEditor("one", { services })
  ui.press("y", "y")
  await new Promise((done) => setImmediate(done))
  ui.terminal.settle()
  assert.equal(ui.app.state.notifications.at(0)?.level, "error")
  assert.match(ui.app.state.notifications.at(0)?.message ?? "", /pbcopy was not found\.$/)
})

test("opening a table writes the statement that reads it", () => {
  const ui = openUiTest()
  const open = (schema: string, name: string) =>
    ui.update((state) => openObject(state, { kind: "table", relation: { schema, name } }))
  open("public", "orders")
  assert.equal(textOf(ui), "SELECT * FROM public.orders;")
  assert.match(ui.screen(), /5 SQL · orders ─/)
  open("public", "Odd Names")
  assert.equal(textOf(ui), 'SELECT * FROM public."Odd Names";')
})

for (const [lines, typed, written] of [
  [1_000, "x", /x{41}/],
  [5_000, "x", /x{41}/],
  // Opens a pair and goes past its end, in turn.
  [5_000, "()", /(\(\)){20}/],
] as const) {
  test(`typing ${typed} in ${lines} lines draws a frame quickly`, (t) => {
    const block = `${statement}\n\n/* a comment\n   on two lines */\n\n`
    const text = block.repeat(Math.ceil(lines / 10)).trimEnd()
    const ui = openEditor(text, { columns: 160, rows: 50 })
    assert.ok(ui.app.state.editor.vim.buffer.lines.length >= lines - 10)
    ui.press(...String(lines / 2), "G", "A")
    const times = Array.from({ length: 41 }, (_, index) => {
      const start = performance.now()
      ui.terminal.type(typed.charAt(index % typed.length))
      return performance.now() - start
    })
    assert.match(textOf(ui), written)
    // The median, so that a pause of the machine does not fail the test.
    const time = times.sort((a, b) => a - b)[20] ?? Number.POSITIVE_INFINITY
    t.diagnostic(`${time.toFixed(2)} ms for each key and its frame`)
    assert.ok(time < timeLimit(16), `it took ${time.toFixed(2)} ms`)
  })
}
