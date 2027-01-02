import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { openUiTest, shownTheme, type UiTest } from "../../../test/helpers/ui.ts"
import { createFakeServices } from "../../core/fakes/index.ts"
import { fakeColumn, fakeTable } from "../../core/fakes/shop.ts"
import type { NewValue } from "../../core/index.ts"
import { focusPanel, openObject } from "../actions.ts"

const value = (text: string | null): NewValue => ({ kind: "value", value: text })

const long = "A text that is much longer than the widest column of the grid.\n\tIt has two lines."
const json = '{"qty": 4, "tags": ["a", "b"], "price": 1.50, "note": "a long text, to be cut"}'

/** The columns of the only row of `notes`, after its key. */
const row = {
  body: long,
  short: "short",
  windows: "one\r\ntwo\r\n",
  mixed: "one\r\ntwo\nthree",
  empty: null,
  data: json,
  small: '{"a": 1}',
  tags: '{newsletter,"beta, closed",a much longer label}',
  few: "{a,b}",
}
type Name = keyof typeof row

/** The app on the only row of a table with long values, whose cells are not read-only. */
async function openNotes(columns = 80, rows = 24, profile = "shop-local"): Promise<UiTest> {
  const services = createFakeServices()
  const text = (name: Name) => fakeColumn(name, "text", { nullable: true })
  services.shop.tables.push(
    fakeTable({
      oid: 17000,
      name: "notes",
      primaryKey: ["id"],
      columns: [
        fakeColumn("id", "bigint"),
        text("body"),
        text("short"),
        text("windows"),
        text("mixed"),
        text("empty"),
        fakeColumn("data", "jsonb", { nullable: true }),
        fakeColumn("small", "jsonb"),
        fakeColumn("tags", "text[]"),
        fakeColumn("few", "text[]"),
      ],
      rows: [["1", ...Object.values(row)]],
    }),
  )
  const ui = openUiTest({ columns, rows, services })
  await ui.settle()
  ui.press(profile === "shop-prod" ? "G" : "0", "enter")
  await ui.settle()
  ui.update((state) => {
    openObject(state, { kind: "query", title: "scratch" }, "SELECT * FROM notes")
    focusPanel(state, "sql")
  })
  ui.press("enter")
  await ui.settle()
  ui.update((state) => {
    focusPanel(state, "results")
    state.notifications = []
  })
  assert.equal(ui.app.state.grid?.rowAt(0)?.length, 10, ui.screen())
  return ui
}

/** Puts the cursor of the grid on a column, then presses keys. */
function on(ui: UiTest, name: Name, ...keys: string[]): void {
  ui.update(({ grid }) => grid?.goToColumn(grid.columns.findIndex((one) => one.name === name)))
  ui.press(...keys)
}

/** Types a command after `:`. */
function command(ui: UiTest, line: string): void {
  ui.press(":")
  ui.terminal.type(line)
  ui.press("enter")
}

function editorOf(ui: UiTest) {
  const { valueEditor } = ui.app.state
  assert.ok(valueEditor !== null, ui.screen())
  return valueEditor
}

const bufferOf = (ui: UiTest) => editorOf(ui).editor.vim.buffer
const isOpen = (ui: UiTest) => ui.app.state.valueEditor !== null
const messages = (ui: UiTest) => ui.app.state.notifications.map(({ message }) => message)

/** The edits in the queue. */
const edits = (ui: UiTest) =>
  ui.app.state.queue.changes.flatMap((change) => (change.kind === "update" ? change.edits : []))

for (const [columns, rows] of [
  [80, 24],
  [160, 50],
] as const) {
  describe(`at ${columns}x${rows}`, () => {
    test("Enter opens JSON that its cell cuts, with one value on each line", async () => {
      const ui = await openNotes(columns, rows)
      on(ui, "data", "enter")
      const screen = ui.screen()
      assert.match(screen, /╭─ data · jsonb ─/)
      assert.match(screen, /│ 1 {3}\{ /)
      assert.match(screen, / {3}1 {3}"qty": 4,/)
      assert.match(screen, / {3}3 {5}"a",/)
      assert.match(screen, / {3}6 {3}"price": 1\.50,/)
      assert.match(screen, /:w queue · :q cancel/)
      assert.match(screen, /Ctrl\+s queue · Ctrl\+e \$EDITOR · .*Ctrl\+c cancel/)
      const name = ui.terminal.find('"qty"')
      assert.ok(name)
      assert.equal(ui.terminal.cell(name.x, name.y).fg, shownTheme.syntax.parameter)
      assert.equal(ui.terminal.cell(name.x, name.y).bg, shownTheme.overlay)
    })

    test("invalid JSON is not queued, and the cursor goes to the mistake", async () => {
      const ui = await openNotes(columns, rows)
      on(ui, "data", "enter", "j", "$", "x", "ctrl+s")
      assert.equal(isOpen(ui), true)
      assert.deepEqual(edits(ui), [])
      const text = "Line 3, column 3: A comma or } is needed here."
      const problem = ui.terminal.find(text)
      assert.ok(problem, ui.screen())
      assert.equal(ui.terminal.cell(problem.x, problem.y).fg, shownTheme.error)
      const { cursor } = ui.terminal.frame
      const mistake = ui.terminal.find('"tags"')
      assert.deepEqual([cursor?.x, cursor?.y], [mistake?.x, mistake?.y])
      assert.deepEqual(bufferOf(ui).cursor, { line: 2, column: 2 })

      // It is said until the text changes, and undoing the mistake is enough.
      ui.press("k")
      assert.ok(ui.terminal.find(text))
      ui.press("A", ",")
      assert.equal(ui.terminal.find(text), null)
      ui.press("escape", "ctrl+s")
      assert.equal(isOpen(ui), false)
      assert.deepEqual(edits(ui), [])
    })

    test("jsonb is queued in its compact form, by :w or Ctrl+s", async () => {
      for (const queue of [(ui: UiTest) => command(ui, "w"), (ui: UiTest) => ui.press("ctrl+s")]) {
        const ui = await openNotes(columns, rows)
        on(ui, "data", "enter", "j", "f", "4", "c", "w")
        ui.terminal.type("12")
        ui.press("escape")
        assert.match(ui.screen(), /data · jsonb \[\+\]/)
        queue(ui)
        assert.equal(isOpen(ui), false)
        assert.deepEqual(edits(ui), [
          {
            column: "data",
            from: json,
            to: value('{"qty":12,"tags":["a","b"],"price":1.50,"note":"a long text, to be cut"}'),
          },
        ])
        assert.match(ui.screen(), /1 queued/)
      }
    })

    test("a text is queued exactly as it is typed", async () => {
      const ui = await openNotes(columns, rows)
      on(ui, "body", "enter")
      assert.match(ui.screen(), /╭─ body · text ─/)
      ui.press("G", "o")
      ui.terminal.input('\x1b[200~  { "a" :  1 }\r\n\x1b[201~')
      ui.press("ctrl+s")
      assert.deepEqual(edits(ui), [
        { column: "body", from: long, to: value(`${long}\n  { "a" :  1 }\n`) },
      ])
    })
  })
}

describe("which editor opens", () => {
  test("Enter edits in the cell what fits there, and E never does", async () => {
    const ui = await openNotes()
    for (const [name, large] of [
      ["body", true],
      ["data", true],
      ["tags", true],
      ["windows", true],
      ["short", false],
      ["small", false],
      ["few", false],
      ["empty", false],
    ] as const) {
      on(ui, name, "enter")
      assert.deepEqual([isOpen(ui), ui.app.state.cellEditor !== null], [large, !large], name)
      ui.press("ctrl+c")
      on(ui, name, "E")
      assert.equal(isOpen(ui), true, name)
      ui.press("ctrl+c")
      on(ui, name, "i")
      assert.notEqual(ui.app.state.cellEditor, null, name)
      ui.press("escape")
    }
    assert.deepEqual(edits(ui), [])
  })

  test("a wide column shows the value, so Enter edits it there", async () => {
    const ui = await openNotes(160, 50)
    on(ui, "tags", "4", "0", ">", "enter")
    assert.equal(isOpen(ui), false)
    assert.notEqual(ui.app.state.cellEditor, null)
  })

  test("E takes the other types too, and their codec checks the text", async () => {
    const ui = await openNotes()
    ui.press("0", "E")
    assert.match(ui.screen(), /id · bigint/)
    ui.press("A")
    ui.terminal.type("x")
    ui.press("ctrl+s")
    assert.match(ui.screen(), /"1x" is not a valid bigint/)
    ui.press("backspace")
    ui.terminal.type("2")
    ui.press("ctrl+s")
    assert.deepEqual(edits(ui), [{ column: "id", from: "1", to: value("12") }])
  })

  test("a cell that is locked says why, and so does a read-only profile", async () => {
    const ui = await openNotes(80, 24, "shop-prod")
    for (const key of ["enter", "E"]) {
      on(ui, "data", key)
      assert.equal(isOpen(ui), false)
    }
    assert.deepEqual(messages(ui), ["This profile is read-only. Connect with another one to edit."])
  })
})

describe("the value that is queued", () => {
  test("nothing, when it is confirmed as it was or only laid out in another way", async () => {
    const ui = await openNotes()
    for (const name of ["body", "windows", "empty", "data", "small", "tags"] as const) {
      on(ui, name, "E", "ctrl+s")
      assert.equal(isOpen(ui), false, name)
    }
    on(ui, "data", "E", "j", "o", "ctrl+s")
    on(ui, "tags", "E", "j", "o", "ctrl+s")
    assert.equal(isOpen(ui), false)
    assert.deepEqual(edits(ui), [])
    assert.equal(ui.app.state.queue.undo(), false)
  })

  test("an array as PostgreSQL writes it", async () => {
    const ui = await openNotes()
    on(ui, "tags", "enter")
    assert.match(ui.screen(), / {3}2 {3}"beta, closed",/)
    ui.press("j", "o")
    ui.terminal.type("new,")
    ui.press("ctrl+s")
    assert.deepEqual(
      edits(ui)[0]?.to,
      value('{newsletter,new,"beta, closed","a much longer label"}'),
    )
  })

  test("the line breaks of Windows stay in the lines that nobody touched", async () => {
    const ui = await openNotes()
    on(ui, "windows", "enter")
    assert.deepEqual(bufferOf(ui).lines, ["one", "two", ""])
    ui.press("A")
    ui.terminal.type("!")
    ui.press("ctrl+s")
    assert.deepEqual(edits(ui)[0]?.to, value("one!\r\ntwo\r\n"))
  })

  test("a value that mixes line breaks is only edited in its cell, which keeps them", async () => {
    const ui = await openNotes()
    on(ui, "mixed", "E")
    assert.equal(isOpen(ui), false)
    assert.deepEqual(messages(ui), [
      "mixed mixes several kinds of line breaks. Edit it in its cell.",
    ])
    ui.press("enter")
    assert.equal(ui.app.state.cellEditor?.text, row.mixed)
  })

  test("NULL stays as long as nothing is typed", async () => {
    const ui = await openNotes()
    on(ui, "empty", "E")
    assert.match(ui.screen(), /empty · text · NULL/)
    ui.press("ctrl+s")
    assert.deepEqual(edits(ui), [])
    ui.press("E", "i", "a")
    assert.match(ui.screen(), /empty · text \[\+\]/)
    ui.press("ctrl+s")
    assert.deepEqual(edits(ui), [{ column: "empty", from: null, to: value("a") }])
  })

  test("a queued value is what is edited next, and the original one removes the change", async () => {
    const ui = await openNotes()
    on(ui, "data", "E", "d", "G", "i")
    ui.terminal.type("[1, 2]")
    ui.press("ctrl+s", "E")
    assert.deepEqual(bufferOf(ui).lines, ["[", "  1,", "  2", "]"])
    ui.press("d", "G", "i")
    ui.terminal.type(json)
    ui.press("ctrl+s")
    assert.deepEqual(edits(ui), [])
  })
})

describe("the keys", () => {
  test("motions, operators, counts, search and undo are those of the SQL editor", async () => {
    const ui = await openNotes()
    on(ui, "data", "enter", "2", "j")
    assert.equal(bufferOf(ui).cursor.line, 2)
    ui.press("G")
    assert.equal(bufferOf(ui).cursor.line, 8)
    ui.press("g")
    assert.match(ui.terminal.screen().at(-2) ?? "", / g$/)
    ui.press("g", "w", "w")
    assert.deepEqual(bufferOf(ui).cursor, { line: 1, column: 3 })
    ui.press("/")
    ui.terminal.type("note")
    assert.match(ui.terminal.screen().at(-1) ?? "", /^ \/note/)
    assert.deepEqual(ui.terminal.frame.cursor, { x: 6, y: 23, shape: "bar" })
    ui.press("enter")
    assert.equal(bufferOf(ui).cursor.line, 7)
    ui.press("d", "d")
    assert.equal(bufferOf(ui).lines.length, 8)
    ui.press("u", "V", "k")
    assert.match(ui.screen(), / VISUAL /)
    ui.press("d", "u")
    assert.equal(editorOf(ui).modified, false)
    ui.press("/")
    ui.terminal.type("nowhere")
    ui.press("enter")
    assert.deepEqual(messages(ui), ['"nowhere" was not found.'])
  })

  test("r and the scroll work as in the SQL editor, and quotes are not closed", async () => {
    const ui = await openNotes()
    on(ui, "short", "E", "r", "S", "A")
    ui.terminal.type(" isn't (")
    const { scroll, vim } = editorOf(ui).editor
    assert.equal(vim.buffer.text, "Short isn't (")
    ui.terminal.input(`\x1b[200~${"\nline".repeat(60)}\x1b[201~`)
    ui.press("escape", "g", "g", "3", "ctrl+x", "ctrl+e")
    assert.deepEqual([scroll.top, vim.buffer.cursor.line], [3, 3])
    ui.press("ctrl+y")
    assert.deepEqual([scroll.top, vim.buffer.cursor.line], [2, 3])
  })

  test("= lays out the whole value again, and refuses what is not valid", async () => {
    const ui = await openNotes()
    on(ui, "small", "E", "d", "G", "i")
    ui.terminal.type('{"a":[1,2]}')
    ui.press("escape", "=", "=")
    assert.deepEqual(bufferOf(ui).lines, ["{", '  "a": [', "    1,", "    2", "  ]", "}"])
    ui.press("u")
    assert.equal(bufferOf(ui).text, '{"a":[1,2]}')
    ui.press("0", "x", "=", "=")
    assert.equal(bufferOf(ui).text, '"a":[1,2]}')
    assert.match(ui.screen(), /Line 1, column 4: Nothing can follow the end of the value\./)
  })

  test("they never reach the panels", async () => {
    const ui = await openNotes()
    on(ui, "body", "enter", "q", "tab", "?", "enter", "g", "2", "escape")
    assert.equal(isOpen(ui), true)
    assert.equal(ui.stops(), 0)
    assert.equal(ui.app.state.focus, "results")
    assert.equal(ui.app.state.help, null)
    assert.equal(editorOf(ui).modified, false)
  })

  test("a register is shared with the SQL editor", async () => {
    const ui = await openNotes()
    on(ui, "body", "enter", "y", "y", "ctrl+c")
    ui.update((state) => focusPanel(state, "sql"))
    ui.press("p")
    assert.match(ui.app.state.editor.vim.buffer.text, /\nA text that is much longer/)
  })

  test(":q leaves the value as it was, whatever was typed", async () => {
    for (const line of ["q", "q!"]) {
      const ui = await openNotes()
      on(ui, "body", "enter", "d", "d")
      command(ui, line)
      assert.equal(isOpen(ui), false)
      assert.deepEqual(edits(ui), [])
      assert.equal(ui.stops(), 0)
    }
  })

  test("Ctrl+c goes back to normal mode first, then leaves", async () => {
    const ui = await openNotes()
    for (const keys of [["i"], ["v"], ["/"]]) {
      on(ui, "body", "enter", ...keys, "ctrl+c")
      assert.equal(editorOf(ui).editor.vim.mode, "normal")
      assert.equal(editorOf(ui).editor.vim.prompt, undefined)
      ui.press("ctrl+c")
      assert.equal(isOpen(ui), false)
    }
  })

  test("the registers are those of the SQL panel", async () => {
    const ui = await openNotes()
    on(ui, "body", "enter", '"', "a", "y", "w", ":", "q", "enter")
    assert.equal(isOpen(ui), false)
    ui.update((state) => {
      openObject(state, { kind: "query", title: "other" }, "")
      focusPanel(state, "sql")
    })
    ui.press('"', "a", "P", '"', "b", "y", "y")
    assert.equal(ui.app.state.editor.vim.buffer.text, "A ")
    ui.update((state) => focusPanel(state, "results"))
    ui.press("g", "T")
    on(ui, "body", "enter", "G", '"', "b", "p")
    assert.match(bufferOf(ui).text, /\nA $/)
  })

  test("a macro is recorded and played there, and the SQL panel has the same ones", async () => {
    const ui = await openNotes()
    on(ui, "body", "enter", "g", "g", "0")
    const { text } = bufferOf(ui)
    ui.press("q", "a")
    assert.match(ui.screen(), /╭─ body · text · recording @a ─/)
    ui.press("x", "q", "@", "a")
    assert.doesNotMatch(ui.screen(), /recording/)
    assert.equal(bufferOf(ui).text, text.slice(2))
    ui.press("ctrl+c")
    ui.update((state) => {
      openObject(state, { kind: "query", title: "other" }, "abc")
      focusPanel(state, "sql")
    })
    ui.press("@", "@")
    assert.equal(ui.app.state.editor.vim.buffer.text, "bc")
  })

  test("Ctrl+c stops a macro that is played, and leaves the value open", async () => {
    const ui = await openNotes()
    on(ui, "body", "enter")
    const { text } = bufferOf(ui)
    ui.update((state) => state.editor.vim.register.record("a", "ix\x1bu@a"))
    ui.press("@", "a", "x", ":")
    assert.equal(editorOf(ui).editor.vim.playing, "a")
    assert.match(ui.terminal.screen().at(-1) ?? "", /Playing the macro "a/)
    ui.press("ctrl+c")
    await ui.settle()
    assert.equal(isOpen(ui), true)
    assert.equal(editorOf(ui).editor.vim.playing, undefined)
    // It can stop after any of its keys: one undo takes back what it did.
    ui.press("u")
    assert.equal(bufferOf(ui).text, text)
    ui.press("ctrl+c")
    assert.equal(isOpen(ui), false)
  })

  test("its marks are its own", async () => {
    const ui = await openNotes()
    ui.update((state) => {
      openObject(state, { kind: "query", title: "other" }, "abc")
      focusPanel(state, "sql")
    })
    ui.press("m", "A")
    ui.update((state) => focusPanel(state, "results"))
    ui.press("g", "T")
    on(ui, "body", "enter", "g", "g", "0")
    ui.press("'", "A")
    assert.deepEqual(messages(ui), ['The mark "A" is not set.'])
    assert.equal(isOpen(ui), true)
    ui.press("l", "m", "A", "G", "`", "A")
    assert.deepEqual(bufferOf(ui).cursor, { line: 0, column: 1 })
    ui.press("ctrl+c")
    assert.equal(isOpen(ui), false)
  })

  test("the commands of the app do not work there, and are not completed", async () => {
    const ui = await openNotes()
    on(ui, "body", "enter")
    command(ui, "run")
    assert.deepEqual(messages(ui), [":run does not work here. Type :w or :q."])
    assert.equal(isOpen(ui), true)
    ui.press(":", "tab")
    assert.match(ui.terminal.screen().at(-1) ?? "", /^ :q$/)
    ui.press("tab")
    assert.match(ui.terminal.screen().at(-1) ?? "", /^ :w$/)
    ui.press("escape")
    assert.equal(isOpen(ui), true)
    ui.press("ctrl+c", ":", "tab")
    assert.doesNotMatch(ui.terminal.screen().at(-1) ?? "", /^ :[qw]$/)
  })
})

describe("$EDITOR", () => {
  test("gets the value as it is laid out, and gives back one undo step", async () => {
    const ui = await openNotes()
    const { externalEditor } = ui.services
    on(ui, "data", "enter")
    const before = bufferOf(ui).text
    externalEditor.answer = (text) => ({ saved: true, text: text.replace("4", "5") })
    ui.press("ctrl+e")
    await ui.settle()
    assert.equal(ui.lends(), 1)
    assert.deepEqual(externalEditor.calls, [{ text: before, command: null }])
    assert.equal(externalEditor.language, "json")
    assert.match(ui.screen(), /"qty": 5,/)
    ui.press("u")
    assert.equal(bufferOf(ui).text, before)
    ui.press("ctrl+r", "ctrl+s")
    assert.deepEqual(
      edits(ui)[0]?.to,
      value('{"qty":5,"tags":["a","b"],"price":1.50,"note":"a long text, to be cut"}'),
    )
  })

  test("a text is not said to be SQL, and a failure changes nothing", async () => {
    const ui = await openNotes()
    const { externalEditor } = ui.services
    on(ui, "body", "enter")
    externalEditor.answer = () => ({ saved: false, reason: "The editor failed." })
    ui.press("ctrl+e")
    await ui.settle()
    assert.equal(externalEditor.language, "text")
    assert.equal(editorOf(ui).modified, false)
    assert.deepEqual(messages(ui), ["The editor failed."])
  })
})

test(". repeats in a value, and the last change is that of the SQL editor too", async () => {
  const ui = await openNotes()
  on(ui, "small", "E", "d", "G", "i")
  ui.terminal.type("a b c d")
  ui.press("escape", "0", "d", "w", ".", "~", "J")
  assert.equal(bufferOf(ui).text, "C d")
  ui.press("x", "ctrl+c")
  ui.update((state) => {
    openObject(state, { kind: "query", title: "scratch" }, "xyz")
    focusPanel(state, "sql")
  })
  ui.press("2", ".")
  assert.equal(ui.app.state.editor.vim.buffer.text, "z")
})

test("the text objects of the SQL editor work in a value, apart from statements", async () => {
  const ui = await openNotes()
  on(ui, "data", "enter", "j", "d", "i", '"')
  assert.match(bufferOf(ui).text, /^\{\n {2}"": 4,/)
  ui.press("u", "j", "d", "i", "[")
  assert.match(bufferOf(ui).text, /"tags": \[\n {2}\],/)
  ui.press("u")
  const before = bufferOf(ui).text
  ui.press("d", "a", "s")
  assert.equal(bufferOf(ui).text, before)
  assert.equal(editorOf(ui).editor.vim.pending, "")
})

test("rows that are replaced close the editor, and say so", async () => {
  const ui = await openNotes()
  ui.update((state) => focusPanel(state, "sql"))
  ui.press("enter")
  ui.update((state) => focusPanel(state, "results"))
  on(ui, "body", "enter")
  assert.equal(isOpen(ui), true)
  await ui.settle()
  assert.equal(isOpen(ui), false)
  assert.ok(messages(ui).includes("The rows were replaced: the value being typed was not queued."))
})
