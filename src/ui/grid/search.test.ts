// The search in the rows in memory, with the keys of the app.
import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { timeLimit } from "../../../test/helpers/speed.ts"
import { openUiTest, shownTheme } from "../../../test/helpers/ui.ts"
import type { Row } from "../../core/index.ts"
import { focusPanel, notify } from "../actions.ts"
import { confirm } from "../components/dialog.ts"
import { themes } from "../theme.ts"
import { columnOf } from "./columns.ts"
import { Grid, type GridOptions } from "./grid.ts"
import { plainColumns, SyntheticSource } from "./testing.ts"

/** A source with these rows. */
function table(...rows: readonly Row[]): SyntheticSource {
  const content = (row: number, column: number) => rows[row]?.[column] ?? null
  return new SyntheticSource(rows.length, rows[0]?.length ?? 0, content)
}

/** The app with the rows of a source in the Results tab, which has the focus. */
async function open(
  source: SyntheticSource,
  size: { columns?: number; rows?: number } = {},
  options: Partial<GridOptions> = {},
) {
  const ui = openUiTest(size)
  const { run } = ui.app
  const grid = new Grid({ source, columns: plainColumns(source), windowSize: 200, run, ...options })
  ui.update((state) => {
    state.grid = grid
    focusPanel(state, "results")
  })
  await ui.settle()
  return {
    ui,
    grid,
    /** Presses the keys, written as for a binding, and waits for the rows. */
    go: async (keys: string) => {
      ui.press(...keys.split(" "))
      await ui.settle()
    },
    cursor: () => [grid.row, grid.column],
    /** The colours of a text on the screen. */
    look: (text: string) => {
      const at = ui.terminal.find(text)
      assert.ok(at, `${text} is not on the screen`)
      return ui.terminal.cell(at.x, at.y)
    },
    message: () => ui.app.state.notifications.at(0)?.message ?? null,
  }
}

const people = () =>
  table(
    ["Ann", "ann@shop.test", "paid"],
    ["Bob", null, "new"],
    ["Joanna", "jo@shop.test", "paid"],
    ["Zed", "zed@shop.test", "ANNULLED"],
  )

for (const [columns, rows] of [
  [80, 24],
  [160, 50],
] as const) {
  describe(`at ${columns}x${rows}`, () => {
    test("the text is typed below the rows, and the footer counts the matches", async () => {
      const { ui, go, cursor } = await open(people(), { columns, rows })
      assert.match(ui.screen(), /\n .*\/ find · /)
      await go("/ a n n")
      assert.match(ui.screen(), /│ \/ann +│\n/)
      assert.match(ui.screen(), /\n +COMMAND /)
      assert.match(ui.screen(), /\n Enter stay on the match · Esc cancel$/)
      const at = ui.terminal.find("/ann")
      assert.ok(at)
      assert.deepEqual(ui.terminal.frame.cursor, { x: at.x + 4, y: at.y })
      assert.match(ui.screen(), / match 1 of 4 · row 1 of 4 · c0 text · 0 ms ─╯/)
      await go("enter")
      assert.doesNotMatch(ui.screen(), /\/ann/)
      assert.match(ui.screen(), /\n +NORMAL /)
      assert.equal(ui.terminal.frame.cursor, null)
      await go("n")
      assert.deepEqual(cursor(), [0, 1])
      assert.match(ui.screen(), / match 2 of 4 · row 1 of 4 · c1 text · 0 ms ─╯/)
      await go("j")
      assert.match(ui.screen(), / 4 matches · row 2 of 4 · c1 text · 0 ms ─╯/)
    })

    test("the cell found is in view, on a far row and column", async () => {
      const source = new SyntheticSource(1000, 60)
      const { ui, go, cursor } = await open(source, { columns, rows }, { windowSize: 1000 })
      await go("/ r 9 0 1 c 5 7")
      assert.deepEqual(cursor(), [901, 57])
      const at = ui.terminal.find("r901c57")
      assert.ok(at)
      assert.equal(ui.terminal.cell(at.x, at.y).bg, shownTheme.cursor)
      await go("escape")
      assert.deepEqual(cursor(), [0, 0])
      assert.ok(ui.terminal.find("r0c0"))
    })
  })
}

test("n and N go through the matches by row then column, around both ends, with counts", async () => {
  const { go, cursor } = await open(people())
  await go("/ a n n enter")
  for (const [keys, row, column] of [
    ["n", 0, 1],
    ["n", 2, 0],
    ["n", 3, 2],
    ["n", 0, 0],
    ["N", 3, 2],
    ["N", 2, 0],
    ["2 N", 0, 0],
    ["3 n", 3, 2],
    ["9 n", 0, 0],
    ["1 0 N", 2, 0],
    // From a cell that does not match.
    ["k", 1, 0],
    ["n", 2, 0],
    ["k", 1, 0],
    ["N", 0, 1],
    ["$", 0, 2],
    ["n", 2, 0],
  ] as const) {
    await go(keys)
    assert.deepEqual(cursor(), [row, column], keys)
  }
})

test("n and N visit every match in order, across the windows of rows", async () => {
  const value = (row: number, column: number) => ((row * 7 + column) % 11 === 0 ? "yes" : "no")
  const source = new SyntheticSource(60, 4, value)
  const { grid, go, cursor } = await open(source, {}, { windowSize: 7 })
  for (let row = 0; row < 60; row += 5) {
    await go(row === 0 ? "g g" : "5 j")
  }
  await go("g g")
  assert.equal(grid.loadedCount, 60)
  const expected: number[][] = []
  for (let row = 0; row < 60; row++) {
    for (let column = 0; column < 4; column++) {
      if (value(row, column) === "yes") {
        expected.push([row, column])
      }
    }
  }
  await go("/ y e s enter")
  for (const [index, cell] of expected.entries()) {
    assert.deepEqual(cursor(), cell)
    assert.equal(grid.search.positionOf({ row: grid.row, column: grid.column }), index + 1)
    await go("n")
  }
  assert.deepEqual(cursor(), expected[0])
  for (const cell of expected.toReversed()) {
    await go("N")
    assert.deepEqual(cursor(), cell)
  }
})

test("typing goes to the first match from where the search started, around the end", async () => {
  const { go, cursor } = await open(people())
  await go("2 j")
  for (const [key, row, column] of [
    ["/", 2, 0],
    ["a", 2, 0],
    ["n", 2, 0],
    ["n", 2, 0],
    ["@", 0, 1],
    ["backspace", 2, 0],
    ["ctrl+u", 2, 0],
    ["z", 3, 0],
    ["x", 2, 0],
  ] as const) {
    await go(key)
    assert.deepEqual(cursor(), [row, column], key)
  }
})

test("the cells of the row before the start come last", async () => {
  const { go, cursor } = await open(table(["x1", "b", "x2"], ["c", "d", "e"]))
  await go("l /")
  await go("x")
  assert.deepEqual(cursor(), [0, 2])
  await go("1")
  assert.deepEqual(cursor(), [0, 0])
})

test("a capital letter makes the case matter, and NULL is not text", async () => {
  const { grid, go, cursor } = await open(people())
  await go("/ A N N")
  assert.equal(grid.search.count, 1)
  assert.deepEqual(cursor(), [3, 2])
  await go("ctrl+u n u l l")
  assert.equal(grid.search.count, 1)
  await go("ctrl+u N U L L")
  assert.equal(grid.search.count, 1)
  assert.deepEqual(cursor(), [3, 2])
  await go("escape")
  const nothing = await open(table([null], ["x"]))
  await nothing.go("/ n u l l")
  assert.equal(nothing.grid.search.count, 0)
})

test("the matches are highlighted, and the one under the cursor is underlined", async () => {
  const { go, look } = await open(people())
  await go("/ s h o p enter")
  assert.equal(look("shop.test").bg, shownTheme.cursor)
  assert.equal(look("shop.test").underline, true)
  assert.notEqual(look("ann@").underline, true)
  await go("n")
  assert.equal(look("shop.test").bg, shownTheme.match)
  assert.equal(look("shop.test").fg, shownTheme.onAccent)
  assert.equal(look("ann@").bg, shownTheme.background)
  assert.equal(look("zed@").bg, shownTheme.background)
})

test("a match that the cell does not show highlights all that it shows", async () => {
  const { go, look } = await open(table(["first", "z"], [`${"long ".repeat(100)}needle`, "z"]))
  await go("/ n e e d l e enter")
  assert.equal(look("long long").underline, true)
  await go("k")
  assert.equal(look("long long").bg, shownTheme.match)
})

test("the matches can be read in any theme, with and without the focus", async () => {
  const { ui, go } = await open(people())
  await go("/ a enter")
  for (const theme of Object.values(themes)) {
    for (const focus of ["results", "sql"] as const) {
      ui.update((state) => {
        state.theme = theme
        focusPanel(state, focus)
      })
      let found = 0
      for (let y = 0; y < 24; y++) {
        for (let x = 0; x < 80; x++) {
          const { text, fg, bg, underline } = ui.terminal.cell(x, y)
          assert.ok(text.trim() === "" || fg !== bg || fg === "default", `${text} at ${x},${y}`)
          found += bg === theme.match || underline === true ? 1 : 0
        }
      }
      // Two in "Ann ann@", two in "Joanna", one in each "paid" and one in "ANNULLED".
      assert.equal(found, 7)
    }
  }
})

test("Escape clears the highlights, while typing and after", async () => {
  const { ui, go, cursor, look, message } = await open(people())
  const plain = ui.screen()
  await go("j / s h o p")
  assert.equal(look("shop.test").bg, shownTheme.match)
  await go("escape")
  assert.deepEqual(cursor(), [1, 0])
  assert.equal(look("shop.test").bg, shownTheme.background)
  assert.equal(ui.app.state.mode, "normal")

  await go("/ s h o p enter")
  assert.equal(look("ann@shop.test").bg, shownTheme.background)
  assert.equal(look("shop.test").bg, shownTheme.match)
  await go("escape")
  assert.deepEqual(cursor(), [2, 1])
  assert.equal(look("shop.test").bg, shownTheme.background)
  assert.doesNotMatch(ui.screen(), /match/)
  await go("n")
  assert.deepEqual(cursor(), [2, 1])
  assert.match(message() ?? "", /^There is no search to repeat/)
  ui.update((state) => {
    state.notifications = []
  })
  await go("g g 0")
  assert.equal(ui.screen(), plain)
})

test("Escape while typing goes back to the rows and columns that were in view", async () => {
  const { ui, go } = await open(new SyntheticSource(150, 60))
  await go("4 0 j 3 0 l 3 k 2 h")
  const before = ui.screen()
  await go("/ r 1 4 0 c 5 9")
  assert.notEqual(ui.screen(), before)
  await go("escape")
  assert.equal(ui.screen(), before)
})

test("nothing matches: the search line, the footer and Enter say so", async () => {
  const { ui, go, cursor, message } = await open(people())
  await go("j / z z")
  assert.match(ui.screen(), /│ \/zz +no match │/)
  assert.match(ui.screen(), / no match · row 2 of 4 /)
  assert.deepEqual(cursor(), [1, 0])
  await go("enter")
  assert.equal(message(), 'No row matches "zz".')
  ui.update((state) => {
    state.notifications = []
  })
  await go("N")
  assert.equal(message(), 'No row matches "zz".')
  assert.deepEqual(cursor(), [1, 0])
})

test("Escape dismisses the message when there are no highlights to clear", async () => {
  const { ui, go, message } = await open(people())
  await go("/ s h o p enter")
  ui.update((state) => notify(state, "The server closed the connection.", "error"))
  assert.doesNotMatch(ui.screen(), /Esc dismiss/)
  await go("escape")
  assert.equal(message(), "The server closed the connection.")
  assert.match(ui.screen(), / Esc dismiss/)
  await go("escape")
  assert.equal(message(), null)
  assert.doesNotMatch(ui.screen(), /Esc dismiss/)
})

test("a dialog that opens ends the typing and keeps the search", async () => {
  const { ui, grid, go, cursor } = await open(people())
  await go("/ z e d")
  ui.app.run(async () => {
    await confirm(ui.app, { title: "Leave", message: "Leave now?" })
  })
  await ui.settle()
  assert.equal(ui.app.state.searching, null)
  assert.equal(grid.isTypingSearch, false)
  await go("escape")
  assert.equal(grid.search.pattern, "zed")
  assert.deepEqual(cursor(), [3, 0])
})

test("cells drawn by type: booleans are found by their word, and what follows a cut", async () => {
  const none = { primary: false, foreign: false }
  const columns = [
    columnOf("ok", "boolean", none),
    columnOf("at", "timestamp", none),
    columnOf("other", "text", none),
  ]
  const { grid, go, cursor, look } = await open(
    table(["f", "2026-01-02 10:00:00+05", "x"], ["t", "2026-01-02 11:00:00+07", "t"]),
    {},
    { columns },
  )
  await go("/ t r u e enter")
  assert.equal(grid.search.count, 1)
  assert.deepEqual(cursor(), [1, 0])
  assert.equal(look("true").underline, true)
  await go("/ + 0 7 enter k")
  assert.equal(look("+07").bg, shownTheme.match)
  assert.equal(look("11:00").bg, shownTheme.background)
})

describe("rows that are not loaded", () => {
  test("are not searched, and the footer and the messages say so", async () => {
    const source = new SyntheticSource(5000, 2)
    const { ui, go, cursor, message } = await open(source, { columns: 100 })
    const { length } = source.offsets
    await go("/ c 1 enter")
    assert.match(ui.screen(), / match 1 of 200 in 200 loaded rows · row 1 · c1 text · 0 ms ─╯/)
    await go("N")
    assert.deepEqual(cursor(), [199, 1])
    assert.deepEqual(source.offsets.slice(length), [200])
    await go("/ r 4 0 0 0 enter")
    assert.match(ui.screen(), / no match in 400 loaded rows · /)
    assert.equal(message(), 'No loaded row matches "r4000". Scroll to load others.')
  })

  test("are searched once they are, without moving the cursor", async () => {
    const { ui, grid, go, cursor } = await open(new SyntheticSource(5000, 2), { columns: 100 })
    await go("/ c 1 enter")
    await go("3 0 0 G")
    assert.deepEqual(cursor(), [299, 1])
    assert.equal(grid.search.count, 400)
    assert.match(ui.screen(), / match 300 of 400 in 400 loaded rows · row 300 · c1 /)
    // There is a gap between the rows in memory: the matches are still in order.
    await go("G")
    assert.match(ui.screen(), / match 600 of 600 in 600 loaded rows · row 5000 of 5000 /)
    await go("n")
    assert.deepEqual(cursor(), [0, 1])
  })

  test("are forgotten with their matches when there are too many", async () => {
    const { ui, grid, go } = await open(new SyntheticSource(50_000, 1), { columns: 100 })
    await go("/ c 0 enter")
    for (let step = 0; step < 60; step++) {
      await go("2 0 0 j")
    }
    assert.equal(grid.loadedCount, 10_000)
    assert.equal(grid.search.count, 10_000)
    assert.match(ui.screen(), / of 10000 in 10000 loaded rows · row 12001 · c0 /)
  })

  test("that arrive while the text is typed can have the first match", async () => {
    const source = new SyntheticSource(5000, 2)
    const { ui, go, cursor } = await open(source)
    source.pause()
    ui.press("1", "0", "0", "0", "j", "/", "r", "1", "0", "0", "1")
    assert.match(ui.screen(), /\/r1001 +no match/)
    assert.deepEqual(cursor(), [1000, 0])
    source.resume()
    await ui.settle()
    assert.deepEqual(cursor(), [1001, 0])
    await go("enter")
    assert.deepEqual(cursor(), [1001, 0])
  })
})

test("while the text is typed, no other key works, and a paste is text", async () => {
  const { ui, grid, go } = await open(people())
  await go("/ q ? 2 + : tab ctrl+l ctrl+d")
  assert.equal(grid.search.pattern, "q?2+:")
  assert.equal(ui.stops(), 0)
  assert.equal(ui.app.state.focus, "results")
  await go("ctrl+u")
  ui.terminal.input("\x1b[200~shop\n.test\x1b[201~")
  assert.equal(grid.search.pattern, "shop .test")
  await go("ctrl+w backspace")
  assert.equal(grid.search.pattern, "shop")
  await go("ctrl+u backspace")
  assert.equal(ui.app.state.searching, null)
})

test("a result without rows or columns can be searched", async () => {
  for (const source of [new SyntheticSource(0, 3), new SyntheticSource(0, 0)]) {
    const { ui, go, cursor, message } = await open(source)
    await go("/ a")
    assert.match(ui.screen(), /\/a +no match/)
    await go("enter")
    assert.equal(message(), 'No row matches "a".')
    await go("n")
    assert.equal(cursor()[0], 0)
  }
})

describe("10,000 loaded rows", () => {
  /** How long a frame lasts at 60 frames a second, in milliseconds. */
  const frame = 1000 / 60

  /** The median time from a key to the end of the frame that shows what it did. */
  async function timeOf(columns: number, text: string) {
    const source = new SyntheticSource(10_000, columns)
    const opened = await open(source, { columns: 160, rows: 50 }, { windowSize: 10_000 })
    assert.equal(opened.grid.loadedCount, 10_000)
    opened.ui.press("/")
    const times: number[] = []
    for (let round = 0; round < 15; round++) {
      for (const key of text) {
        const start = performance.now()
        opened.ui.press(key)
        opened.ui.terminal.settle()
        times.push(performance.now() - start)
      }
      await opened.ui.settle()
      await opened.go("ctrl+u")
    }
    // The median, so that a pause of the machine does not fail the test.
    return times.sort((a, b) => a - b)[times.length >> 1] ?? Number.POSITIVE_INFINITY
  }

  for (const [columns, text] of [
    [10, "c"],
    [10, "Z"],
    [60, "c"],
    [60, "z"],
  ] as const) {
    test(`a key is answered within a frame, for "${text}" in ${columns} columns`, async (t) => {
      const time = await timeOf(columns, text)
      t.diagnostic(`${time.toFixed(2)} ms from the key to the end of its frame`)
      assert.ok(time < timeLimit(frame), `${time.toFixed(2)} ms`)
    })
  }

  test("ten columns take one turn, and more are searched by turns", async () => {
    const small = await open(new SyntheticSource(10_000, 10), {}, { windowSize: 10_000 })
    small.ui.press("/", "c")
    assert.equal(small.grid.search.isDone, true)
    assert.equal(small.grid.search.count, 100_000)

    const source = new SyntheticSource(10_000, 60)
    const { ui, grid, go, cursor } = await open(source, {}, { windowSize: 10_000 })
    ui.press("/", "r", "9")
    assert.equal(grid.search.isDone, false)
    assert.match(ui.screen(), / searching… in 10000 loaded rows · row 10 /)
    assert.deepEqual(cursor(), [9, 0])
    await ui.settle()
    assert.equal(grid.search.isDone, true)
    assert.match(ui.screen(), / match 1 of \d+ in 10000 loaded rows · row 10 /)

    // A match that is found by a later turn, and one that Enter does not wait for.
    ui.press("ctrl+u", ..."r9998c7")
    assert.doesNotMatch(ui.screen(), /no match/)
    assert.deepEqual(cursor(), [0, 0])
    await ui.settle()
    assert.deepEqual(cursor(), [9998, 7])
    await go("escape")
    ui.press("/", ..."r9998c7", "enter")
    assert.deepEqual(cursor(), [9998, 7])
    assert.equal(grid.search.isDone, true)
    ui.press("escape", "/", "c", "enter", "N")
    assert.equal(grid.search.count, 600_000)
    await ui.settle()
  })
})
