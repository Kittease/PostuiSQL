// The mouse on the panels: what a click and a turn of the wheel do on each of them.
import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { openUiTest, type UiTest, type UiTestOptions } from "../../test/helpers/ui.ts"
import { showTab } from "./actions.ts"
import { confirm, select } from "./components/dialog.ts"
import { setItems } from "./components/list.ts"
import { openSample } from "./demo.ts"
import { Grid } from "./grid/grid.ts"
import { plainColumns, SyntheticSource } from "./grid/testing.ts"
import type { Action } from "./keymap/keymap.ts"
import { doubleClickMs } from "./mouse.ts"

const sizes = [
  [80, 24],
  [160, 50],
] as const

/** Opens the app on the sample table, with the focus on its rows. */
async function openRows(options: UiTestOptions = {}): Promise<UiTest> {
  const ui = openUiTest(options)
  await ui.settle()
  ui.app.run(() => openSample(ui.app))
  await ui.settle()
  return ui
}

/** The same, with rows whose values tell their place. */
async function openMany(options: UiTestOptions = {}, rowCount = 1000, columnCount = 40) {
  const ui = await openRows(options)
  const source = new SyntheticSource(rowCount, columnCount)
  const columns = plainColumns(source)
  const grid = new Grid({ source, columns, windowSize: 200, run: ui.app.run })
  ui.update((state) => {
    state.grid = grid
  })
  await ui.settle()
  return { ui, grid }
}

function placeOf(ui: UiTest, text: string) {
  const place = ui.terminal.find(text)
  assert.ok(place, `${text} is not on the screen`)
  return place
}

/** Clicks on the first place where a text is. */
function clickOn(ui: UiTest, text: string, right = 0): void {
  const { x, y } = placeOf(ui, text)
  ui.terminal.click(x + right, y)
}

/** Puts a text in the SQL panel. */
function write(ui: UiTest, text: string): void {
  ui.update(({ editor }) => {
    editor.vim.replaceText(text)
    editor.vim.goTo({ line: 0, column: 0 })
  })
}

const numbered = (count: number) =>
  Array.from({ length: count }, (_, index) => `SELECT ${index + 1};`).join("\n")

for (const [columns, rows] of sizes) {
  describe(`the mouse at ${columns}x${rows}`, () => {
    test("a click on the border or in a panel gives it the focus", async () => {
      const ui = await openRows({ columns, rows })
      for (const [title, id] of [
        ["1 Profiles", "profiles"],
        ["2 Schema", "schema"],
        ["3 Changes", "changes"],
        ["4 Queries", "queries"],
        ["5 SQL", "sql"],
        ["6  ", "results"],
      ] as const) {
        const { x, y } = placeOf(ui, title)
        ui.terminal.click(x, y)
        assert.equal(ui.app.state.focus, id)
        ui.update((state) => {
          state.focus = id === "profiles" ? "schema" : "profiles"
          state.lastSidebar = state.focus
        })
        const below = placeOf(ui, title)
        ui.terminal.click(below.x, below.y + 1)
        assert.equal(ui.app.state.focus, id)
      }
    })

    test("the status line and the hints take no click and no wheel", async () => {
      const ui = await openRows({ columns, rows })
      const before = ui.screen()
      for (const y of [rows - 2, rows - 1]) {
        ui.terminal.click(4, y)
        ui.terminal.wheel(4, y, "down")
      }
      assert.equal(ui.screen(), before)
    })

    test("a click selects the row of a list, and opens nothing", async () => {
      const ui = openUiTest({ columns, rows })
      await ui.settle()
      const { list } = ui.app.state.profiles
      clickOn(ui, "shop-staging")
      assert.equal(list.items[list.visible[list.cursor] ?? -1]?.label, "shop-staging")
      clickOn(ui, "shop-staging")
      await ui.settle()
      assert.equal(ui.app.state.session.connection, null)
    })

    test("the wheel scrolls the list under the pointer, without the focus", async () => {
      const ui = await openRows({ columns, rows })
      const { list } = ui.app.state.schema
      ui.update((state) => {
        state.lastSidebar = "schema"
        setItems(
          list,
          Array.from({ length: 200 }, (_, index) => ({
            id: `${index}`,
            label: `item ${index}`,
            kind: "item",
            depth: 0,
          })),
        )
        list.cursor = 0
      })
      const { x, y } = placeOf(ui, "2 Schema")
      ui.terminal.wheel(x, y + 1, "down")
      assert.equal(ui.app.state.focus, "results")
      assert.deepEqual([list.offset, list.cursor], [3, 3])
      ui.terminal.wheel(x, y + 1, "up")
      assert.deepEqual([list.offset, list.cursor], [0, Math.min(3, list.rows - 1)])
      ui.terminal.wheel(x, y + 1, "up")
      assert.equal(list.offset, 0)
    })

    test("a click goes to a cell of the grid", async () => {
      const { ui, grid } = await openMany({ columns, rows })
      ui.press("ctrl+l", "g", "1")
      assert.equal(ui.app.state.focus, "profiles")
      clickOn(ui, "r4c2")
      assert.deepEqual([ui.app.state.focus, grid.row, grid.column], ["results", 4, 2])
      // The space after a value belongs to its column, and the header has no row.
      clickOn(ui, "r2c1", 5)
      assert.deepEqual([grid.row, grid.column], [2, 1])
      clickOn(ui, "c3")
      assert.deepEqual([grid.row, grid.column], [2, 1])
    })

    test("a click goes to the cell that is drawn, once scrolled and with hidden columns", async () => {
      const { ui, grid } = await openMany({ columns, rows })
      ui.press("l", "z", "c", "3", "0", "0", "G", "2", "0", "l")
      await ui.settle()
      const line = ui.terminal.screen().find((one) => /r295c\d+/.test(one)) ?? ""
      const [cell = "", column = ""] = /r295c(\d+)/.exec(line) ?? []
      clickOn(ui, cell)
      assert.deepEqual([grid.row, grid.column], [295, Number(column)])
    })

    test("the wheel scrolls the grid, and the cursor only moves to stay in view", async () => {
      const { ui, grid } = await openMany({ columns, rows })
      ui.press("g", "1", "g", "6", "5", "j")
      const { x, y } = placeOf(ui, "r5c0")
      ui.terminal.wheel(x, y, "down")
      assert.match(ui.screen(), /r3c0/)
      assert.doesNotMatch(ui.screen(), /r2c0/)
      assert.equal(grid.row, 5)
      ui.terminal.wheel(x, y, "down")
      assert.equal(grid.row, 6)
      ui.terminal.wheel(x, y, "up")
      ui.terminal.wheel(x, y, "up")
      ui.terminal.wheel(x, y, "up")
      assert.match(ui.screen(), /r0c0/)
      ui.press("G")
      await ui.settle()
      const last = ui.screen()
      ui.terminal.wheel(x, y, "down")
      assert.equal(ui.screen(), last)
    })

    test("a click on the box of a row or of the header toggles it", async () => {
      const { ui, grid } = await openMany({ columns, rows }, 6, 3)
      const box = placeOf(ui, "◻")
      ui.terminal.click(box.x, box.y + 3)
      assert.deepEqual([grid.isSelected(2), grid.selectedCount, grid.row], [true, 1, 2])
      ui.terminal.click(box.x + 1, box.y + 6)
      assert.deepEqual([grid.isSelected(5), grid.selectedCount, grid.row], [true, 2, 5])
      ui.terminal.click(box.x, box.y + 3)
      assert.deepEqual([grid.isSelected(2), grid.selectedCount], [false, 1])
      ui.terminal.click(box.x, box.y)
      assert.equal(grid.selectedCount, 6)
      ui.terminal.click(box.x, box.y)
      assert.equal(grid.selectedCount, 0)
      // Below the last row, there is nothing to toggle.
      ui.terminal.click(box.x, box.y + 7)
      assert.equal(grid.selectedCount, 0)
    })

    test("a range follows a click, and ends on the box that is clicked", async () => {
      const { ui, grid } = await openMany({ columns, rows }, 6, 3)
      ui.press("V")
      clickOn(ui, "r2c1")
      assert.deepEqual([grid.isSelectingRange, grid.selectedCount], [true, 3])
      const box = placeOf(ui, "◻")
      ui.terminal.click(box.x, placeOf(ui, "r4c0").y)
      assert.deepEqual([grid.isSelectingRange, grid.selectedCount, grid.row], [false, 5, 4])
    })

    test("a click shows a tab of the results, those that are not in view included", async () => {
      const ui = await openRows({ columns, rows })
      for (const [title, id] of [
        ["Structure", "structure"],
        ["Explain", "explain"],
        ["Results", "results"],
      ] as const) {
        ui.update((state) => {
          state.focus = "schema"
        })
        const { y } = placeOf(ui, "6  ")
        const x = ui.terminal.screen()[y]?.indexOf(title) ?? -1
        ui.terminal.click(x, y)
        assert.deepEqual([ui.app.state.tab, ui.app.state.focus], [id, "results"])
      }
    })

    test("a click places the cursor of the editor, on the character that is drawn", async () => {
      const ui = await openRows({ columns, rows })
      write(ui, "SELECT '漢字', id\nFROM orders\n\n")
      const { buffer } = ui.app.state.editor.vim
      clickOn(ui, "FROM", 2)
      assert.equal(ui.app.state.focus, "sql")
      assert.deepEqual(buffer.cursor, { line: 1, column: 2 })
      // The right half of a wide character is that character.
      clickOn(ui, "'漢", 4)
      assert.deepEqual(buffer.cursor, { line: 0, column: 9 })
      // Past the end of a line, then below the text, then on the line numbers.
      clickOn(ui, "FROM", 30)
      assert.deepEqual(buffer.cursor, { line: 1, column: 10 })
      const { x, y } = placeOf(ui, "FROM")
      ui.terminal.click(x, y + 3)
      assert.deepEqual(buffer.cursor, { line: 3, column: 0 })
      ui.terminal.click(x - 3, y)
      assert.deepEqual(buffer.cursor, { line: 1, column: 0 })
    })

    test("the wheel scrolls the editor, and its cursor only moves to stay in view", async () => {
      const ui = await openRows({ columns, rows })
      write(ui, numbered(60))
      const { scroll, vim } = ui.app.state.editor
      const { x, y } = placeOf(ui, "SELECT 2;")
      ui.terminal.wheel(x, y, "down")
      assert.deepEqual([scroll.top, vim.buffer.cursor.line, ui.app.state.focus], [3, 3, "results"])
      assert.doesNotMatch(ui.screen(), /SELECT 3;/)
      ui.terminal.wheel(x, y, "up")
      assert.deepEqual([scroll.top, vim.buffer.cursor.line], [0, 3])
      for (let turn = 0; turn < 40; turn++) {
        ui.terminal.wheel(x, y, "down")
      }
      assert.match(ui.screen(), /SELECT 60;/)
      const last = scroll.top
      ui.terminal.wheel(x, y, "down")
      assert.equal(scroll.top, last)
    })
  })
}

describe("a double click", () => {
  /** An app whose only action is Enter in the grid: it writes down the cell. */
  async function openEditable() {
    const edited: string[] = []
    let grid: Grid | null = null
    const edit: Action = {
      id: "test.edit",
      description: "edit the cell",
      bindings: [{ context: "component:grid", keys: "enter" }],
      run: ({ count }) => edited.push(`${count}: r${grid?.row}c${grid?.column}`),
    }
    const many = await openMany({ onlyActions: [() => [edit]] })
    grid = many.grid
    return { ui: many.ui, grid: many.grid, edited }
  }

  for (const [columns, rows] of sizes) {
    test(`on a cell opens its editor at ${columns}x${rows}`, async () => {
      const ui = await openRows({ columns, rows })
      const { y } = placeOf(ui, "1062 ")
      const x = placeOf(ui, "status").x
      const editorOf = () => ui.app.state.cellEditor
      ui.terminal.click(x, y)
      assert.equal(editorOf(), null)
      ui.terminal.click(x, y)
      const editor = editorOf()
      assert.ok(editor !== null, ui.screen())
      const from = editor.text
      assert.equal(editor.target.column.name, "status")
      const { row } = editor.target
      assert.deepEqual("key" in row ? row.key.map(({ value }) => value) : null, ["1062"])
      assert.match(ui.screen(), / INSERT /)
      // The mouse leaves what is being typed alone, on the cell itself and elsewhere.
      ui.press("end", "ctrl+u")
      ui.terminal.type("shipped")
      const before = ui.screen()
      for (const [left, top] of [
        [x, y],
        [x, y],
        [2, 1],
        [x, y + 2],
      ] as const) {
        ui.terminal.click(left, top)
        ui.terminal.wheel(left, top, "down")
      }
      assert.equal(ui.screen(), before)
      assert.equal(editorOf()?.text, "shipped")
      ui.press("enter")
      assert.equal(editorOf(), null)
      assert.deepEqual(
        ui.app.state.queue.changes.map((change) => (change.kind === "update" ? change.edits : [])),
        [[{ column: "status", from, to: { kind: "value", value: "shipped" } }]],
      )
    })
  }

  test("does what Enter does on the cell, each time", async () => {
    const { ui, edited } = await openEditable()
    clickOn(ui, "r3c1")
    assert.deepEqual(edited, [])
    clickOn(ui, "r3c1")
    assert.deepEqual(edited, ["1: r3c1"])
    // The third click starts again.
    clickOn(ui, "r3c1")
    assert.deepEqual(edited, ["1: r3c1"])
    clickOn(ui, "r3c1")
    assert.equal(edited.length, 2)
  })

  test("edits the cell of the first click, even when it scrolled the columns", async () => {
    const { ui, grid, edited } = await openEditable()
    const last = ui.terminal.screen().find((line) => line.includes("r3c0")) ?? ""
    const x = last.lastIndexOf("r3c")
    const { y } = placeOf(ui, "r3c0")
    const drawn = ui.terminal.screen()[y - 4]
    ui.terminal.click(x, y)
    assert.notEqual(ui.terminal.screen()[y - 4], drawn, "the columns did not scroll")
    const { row, column } = grid
    ui.terminal.click(x, y)
    assert.deepEqual(edited, [`1: r${row}c${column}`])
  })

  test("is two clicks at the same place, close in time, with nothing between them", async () => {
    const { ui, edited } = await openEditable()
    const { x, y } = placeOf(ui, "r3c1")
    ui.terminal.click(x, y)
    ui.advance(doubleClickMs + 1)
    ui.terminal.click(x, y)
    ui.terminal.click(x, y + 1)
    ui.terminal.click(x, y)
    ui.press("j")
    ui.terminal.click(x, y)
    ui.terminal.wheel(x, y, "down")
    ui.terminal.click(x, y)
    assert.deepEqual(edited, [])
    ui.advance(doubleClickMs)
    ui.terminal.click(x, y)
    assert.equal(edited.length, 1)
  })

  test("on a box or on the header is only two clicks", async () => {
    const { ui, grid, edited } = await openEditable()
    const box = placeOf(ui, "◻")
    for (const [x, y] of [
      [box.x, box.y + 1],
      [placeOf(ui, "c1").x, box.y],
    ] as const) {
      ui.terminal.click(x, y)
      ui.terminal.click(x, y)
    }
    assert.deepEqual([edited, grid.selectedCount], [[], 0])
  })

  test("in the editor does not run the statement", async () => {
    const ui = await openRows()
    const { results } = ui.app.state.run
    clickOn(ui, "FROM")
    clickOn(ui, "FROM")
    await ui.settle()
    assert.equal(ui.app.state.run.results, results)
  })
})

describe("what is over the panels", () => {
  const everywhere = [
    [2, 1],
    [30, 3],
    [40, 0],
    [30, 14],
    [78, 20],
  ] as const

  test("a click and the wheel behind a dialog do nothing", async () => {
    for (const open of ["confirm", "select"] as const) {
      const { ui, grid } = await openMany()
      ui.app.run(async () => {
        await (open === "confirm"
          ? confirm(ui.app, { title: "Sure?", message: "It cannot be undone." })
          : select(ui.app, { title: "Which?", options: [{ value: "a", label: "a" }] }))
      })
      await ui.settle()
      const before = ui.screen()
      for (const [x, y] of everywhere) {
        ui.terminal.click(x, y)
        ui.terminal.click(x, y)
        ui.terminal.wheel(x, y, "down")
      }
      assert.equal(ui.screen(), before)
      assert.deepEqual([ui.app.state.focus, ui.app.state.tab, grid.row], ["results", "results", 0])
      assert.equal(ui.app.state.dialogs.length, 1)
    }
  })

  test("a dialog that opens between two clicks gets neither a click nor a key", async () => {
    const { ui } = await openMany()
    clickOn(ui, "r3c1")
    let answer: boolean | null = null
    const { x, y } = placeOf(ui, "r3c1")
    ui.app.run(async () => {
      answer = await confirm(ui.app, { title: "Sure?", message: "It cannot be undone." })
    })
    await ui.settle()
    ui.terminal.click(x, y)
    await ui.settle()
    assert.equal(answer, null)
  })

  test("the help, the value of a cell and the command line keep the clicks out", async () => {
    for (const key of ["?", "K", ":"]) {
      const { ui, grid } = await openMany()
      ui.press(key)
      const before = ui.screen()
      for (const [x, y] of everywhere) {
        ui.terminal.click(x, y)
      }
      // The help says that a click does nothing: a key that scrolls nowhere ends that.
      ui.press(...(key === "?" ? ["k"] : []))
      assert.equal(ui.screen(), before)
      assert.deepEqual([ui.app.state.focus, grid.row], ["results", 0])
    }
  })

  test("the wheel scrolls the help", async () => {
    const ui = await openRows()
    ui.press("?")
    ui.terminal.wheel(40, 12, "down")
    assert.equal(ui.app.state.help?.offset, 3)
    ui.terminal.wheel(40, 12, "up")
    assert.equal(ui.app.state.help?.offset, 0)
  })

  test("a click only closes the suggestions of the editor", async () => {
    const ui = await openRows()
    ui.press("g", "5", "o")
    ui.terminal.type("sel")
    await ui.settle()
    const { cursor } = ui.app.state.editor.vim.buffer
    assert.match(ui.screen(), /K SELECT/)
    clickOn(ui, "K SELECT")
    assert.doesNotMatch(ui.screen(), /K SELECT/)
    assert.deepEqual(ui.app.state.editor.vim.buffer.cursor, cursor)
    clickOn(ui, "FROM")
    assert.deepEqual(ui.app.state.editor.vim.buffer.cursor, { line: 0, column: 9 })
  })
})

describe("a click while something is typed", () => {
  test("ends the search of a list or of the rows on its match", async () => {
    const { ui, grid } = await openMany()
    ui.press("/")
    ui.terminal.type("r7c0")
    await ui.settle()
    clickOn(ui, "5 SQL")
    assert.deepEqual([ui.app.state.searching, ui.app.state.focus], [null, "sql"])
    assert.equal(grid.isTypingSearch, false)
    assert.equal(grid.search.pattern, "r7c0")
  })

  test("in the editor drops the pending keys and the selection, as in vim", async () => {
    const ui = await openRows()
    write(ui, numbered(3))
    const { vim } = ui.app.state.editor
    ui.press("g", "5", "2", "d")
    clickOn(ui, "SELECT 2;", 3)
    assert.equal(vim.pending, "")
    ui.press("l", "v")
    clickOn(ui, "SELECT 1;")
    assert.deepEqual(
      [vim.mode, ui.app.state.mode, vim.buffer.selection],
      ["normal", "normal", undefined],
    )
    assert.equal(vim.buffer.text, numbered(3))
  })

  test("in the editor keeps the insert mode, and starts another undo step", async () => {
    const ui = await openRows()
    write(ui, "ab\ncd")
    const { vim } = ui.app.state.editor
    ui.press("g", "5", "i")
    ui.terminal.type("1")
    clickOn(ui, "cd", 2)
    assert.equal(vim.mode, "insert")
    ui.terminal.type("2")
    assert.equal(vim.buffer.text, "1ab\ncd2")
    ui.press("escape", "u")
    assert.equal(vim.buffer.text, "1ab\ncd")
    ui.press("u")
    assert.equal(vim.buffer.text, "ab\ncd")
  })

  test("elsewhere leaves the insert mode, and drops the count typed for a panel", async () => {
    const { ui, grid } = await openMany()
    ui.press("g", "5", "i", "escape", "i")
    clickOn(ui, "r1c0")
    assert.deepEqual([ui.app.state.mode, ui.app.state.editor.vim.mode], ["normal", "normal"])
    ui.press("5")
    clickOn(ui, "r2c0")
    ui.press("j")
    assert.equal(grid.row, 3)
  })
})

test("the tabs that do not fit are shown from their mark", async () => {
  const ui = await openRows({ columns: 60, rows: 16 })
  for (const expected of ["chart", "explain", "relations"]) {
    const { y } = placeOf(ui, "6 ")
    ui.terminal.click(ui.terminal.screen()[y]?.lastIndexOf("… ") ?? -1, y)
    assert.equal(ui.app.state.tab, expected)
  }
  clickOn(ui, " …", 1)
  assert.notEqual(ui.app.state.tab, "relations")
})

test("the lines above the rows move the grid down for the mouse too", async () => {
  const { ui, grid } = await openMany()
  ui.update(({ run }) => {
    const notice = { severity: "NOTICE", code: "00000", message: "Hello", detail: null, hint: null }
    run.results = run.results.map((result) => ({ ...result, notices: [notice] }))
  })
  clickOn(ui, "NOTICE: Hello")
  assert.equal(grid.row, 0)
  clickOn(ui, "r3c1")
  assert.deepEqual([grid.row, grid.column], [3, 1])
})

test("a tab without rows, and a list without items, take the mouse without harm", async () => {
  const ui = await openRows()
  ui.update((state) => showTab(state, "chart"))
  ui.terminal.click(40, 15)
  ui.terminal.wheel(40, 15, "down")
  clickOn(ui, "3 Changes")
  const { x, y } = placeOf(ui, "Nothing queued")
  ui.terminal.click(x, y)
  ui.terminal.wheel(x, y, "down")
  assert.equal(ui.app.state.changes.list.cursor, -1)
})

test("a screen that is too small takes no click", async () => {
  const { ui, grid } = await openMany()
  ui.terminal.resize(40, 10)
  ui.terminal.click(5, 5)
  ui.terminal.wheel(5, 5, "down")
  assert.deepEqual([ui.app.state.focus, grid.row], ["results", 0])
})
