import assert from "node:assert/strict"
import { test } from "node:test"
import { openUiTest, type UiTest } from "../../../test/helpers/ui.ts"
import { focusPanel } from "../actions.ts"
import { ColumnChoices, columnKeys, maxChosenWidth, minChosenWidth } from "./choices.ts"
import { columnGap, columnOf, maxColumnWidth } from "./columns.ts"
import { Grid, type GridOptions } from "./grid.ts"
import { plainColumns, SyntheticSource, valueAt } from "./testing.ts"

const sizes = [
  [80, 24],
  [160, 50],
] as const

interface ColumnsTest {
  ui: UiTest
  grid: Grid
  source: SyntheticSource
  /** Presses the keys, written as for a binding, and waits for the rows. */
  go: (keys: string) => Promise<void>
}

/** Shows a grid in the Results tab, with the focus, and waits for its first rows. */
async function showGrid(
  ui: UiTest,
  source: SyntheticSource,
  options: Partial<GridOptions> = {},
): Promise<ColumnsTest> {
  const { run } = ui.app
  const grid = new Grid({ source, columns: plainColumns(source), windowSize: 200, run, ...options })
  ui.update((state) => {
    state.grid = grid
    focusPanel(state, "results")
  })
  await ui.settle()
  const go = async (keys: string) => {
    ui.press(...keys.split(" "))
    await ui.settle()
  }
  return { ui, grid, source, go }
}

/** The names in the header, in order. */
function headerOf(ui: UiTest): string[] {
  const line = ui.terminal.screen().find((one) => /◻ +c\d/.test(one)) ?? ""
  return line.match(/\bc\d+/g) ?? []
}

/** The width of a column that has another one after it, measured on the header. */
function widthOnScreen(ui: UiTest, column: number, next: number): number {
  const start = ui.terminal.find(` c${column} `)
  const end = ui.terminal.find(` c${next} `)
  assert.ok(start && end, `c${column} and c${next} are not both on the screen`)
  return end.x - start.x - columnGap
}

test("a repeated name has its own key, and the others keep their name", () => {
  const keys = columnKeys(["id", "name", "id", "id 2", "id"])
  assert.deepEqual([keys[0], keys[1], keys[3]], ["id", "name", "id 2"])
  assert.equal(new Set(keys).size, 5)
})

for (const [columns, rows] of sizes) {
  test(`at ${columns}x${rows}, < and > narrow and widen the column, with counts`, async () => {
    const { ui, grid, go } = await showGrid(
      openUiTest({ columns, rows }),
      new SyntheticSource(500, 9),
    )
    // As wide as `r10c1`.
    assert.equal(widthOnScreen(ui, 1, 2), 5)
    await go("l")
    await go(">")
    assert.equal(widthOnScreen(ui, 1, 2), 6)
    await go("1 0 >")
    assert.equal(widthOnScreen(ui, 1, 2), 16)
    await go("2 <")
    assert.equal(widthOnScreen(ui, 1, 2), 14)
    assert.equal(widthOnScreen(ui, 0, 1), 5)
    // Values are cut, and the text of the cursor's cell too.
    await go("1 1 <")
    assert.equal(widthOnScreen(ui, 1, 2), 3)
    assert.match(ui.screen(), / r0… {2}r0c2 /)
    assert.equal(grid.column, 1)
  })

  test(`at ${columns}x${rows}, a width stays between its limits, and answers at once`, async () => {
    const { ui, go } = await showGrid(openUiTest({ columns, rows }), new SyntheticSource(500, 9))
    await go("9 9 9 <")
    assert.equal(widthOnScreen(ui, 0, 1), minChosenWidth)
    // The column fills the panel. One key is enough to see it change.
    await go("9 9 9 >")
    assert.deepEqual(headerOf(ui), ["c0"])
    // The place of the files in the Queries panel is cut too.
    assert.doesNotMatch(ui.screen(), /…(?!\/shop)/)
    await go("1 0 <")
    assert.equal(ui.terminal.find(" c1 ") !== null, true)
    // On a wider screen, no column is wider than what is read of a value.
    ui.terminal.resize(400, rows)
    await go("9 9 9 >")
    assert.equal(widthOnScreen(ui, 0, 1), maxChosenWidth)
  })

  test(`at ${columns}x${rows}, zc hides the column, and h and l skip it`, async () => {
    const { ui, grid, go } = await showGrid(
      openUiTest({ columns, rows }),
      new SyntheticSource(500, 5),
    )
    assert.doesNotMatch(ui.screen(), /hidden/)
    await go("2 l")
    await go("z c")
    assert.deepEqual(headerOf(ui), ["c0", "c1", "c3", "c4"])
    assert.equal(grid.column, 3)
    assert.match(ui.screen(), /row 1 · 1 hidden column · c3 text · 0 ms ─╯/)
    assert.doesNotMatch(ui.screen(), /r\d+c2/)
    await go("h")
    assert.equal(grid.column, 1)
    await go("l")
    assert.equal(grid.column, 3)
    await go("0")
    await go("2 l")
    assert.equal(grid.column, 3)
    await go("z c")
    assert.match(ui.screen(), /row 1 · 2 hidden columns · c4 text · 0 ms ─╯/)
    // The last column is hidden: the cursor has nowhere to go but back.
    await go("z c")
    assert.deepEqual(headerOf(ui), ["c0", "c1"])
    assert.equal(grid.column, 1)
    await go("0")
    await go("z c")
    await go("$")
    assert.equal(grid.column, 1)
    await go("0")
    assert.equal(grid.column, 1)
    assert.equal(ui.terminal.find(valueAt(0, 1)) !== null, true)
  })
}

test("a count hides several columns, and one is always shown", async () => {
  const { ui, grid, go } = await showGrid(openUiTest(), new SyntheticSource(5, 6))
  await go("l")
  await go("3 z c")
  assert.deepEqual(headerOf(ui), ["c0", "c4", "c5"])
  assert.equal(grid.column, 4)
  await go("0")
  await go("9 z c")
  assert.deepEqual(headerOf(ui), ["c5"])
  assert.doesNotMatch(ui.screen(), /only column/)
  await go("z c")
  assert.deepEqual(headerOf(ui), ["c5"])
  assert.match(ui.screen(), /This is the only column shown/)
})

test("widths survive scrolling, and the rows being read again", async () => {
  const { ui, source, go } = await showGrid(openUiTest(), new SyntheticSource(100_000, 60))
  await go("2 0 >")
  await go("l")
  await go("3 <")
  const check = (where: string) => {
    assert.equal(widthOnScreen(ui, 0, 1), 25, where)
    assert.equal(widthOnScreen(ui, 1, 2), 2, where)
  }
  check("before")
  await go("ctrl+f")
  check("a page below")
  await go("$")
  await go("0")
  check("back from the last column")
  // More rows than are kept in memory, so that the first window is read again.
  for (let row = 200; row <= 20_000; row += 200) {
    await go("2 0 0 j")
  }
  check("far below")
  await go("g g")
  check("back at the first rows")
  assert.equal(source.offsets.filter((offset) => offset === 0).length, 2)
  await go("G")
  // `r99999c0` would need more than the chosen width of the second column.
  check("on the last row")
})

test("z= gives every column the width of what is in view", async () => {
  const { ui, go } = await showGrid(openUiTest(), new SyntheticSource(100_000, 9))
  await go("G")
  await go("g g")
  // As wide as `r99999c0`: columns do not shrink by themselves.
  assert.equal(widthOnScreen(ui, 0, 1), 8)
  await go("9 >")
  await go("l")
  await go("9 <")
  await go("l")
  await go("z c")
  await go("z =")
  assert.equal(widthOnScreen(ui, 0, 1), 5)
  assert.equal(widthOnScreen(ui, 1, 3), 5)
  assert.match(ui.screen(), /1 hidden column /)
})

test("a value longer than the automatic limit can be shown whole", async () => {
  const long = "0123456789".repeat(4)
  const { ui, go } = await showGrid(openUiTest(), new SyntheticSource(5, 2), {
    cell: (_value, _column, theme) => ({ text: long, tail: "", color: theme.text, italic: false }),
  })
  assert.equal(widthOnScreen(ui, 0, 1), maxColumnWidth)
  assert.equal(ui.terminal.find(long), null)
  await go("1 2 >")
  assert.notEqual(ui.terminal.find(long), null)
})

test("a chosen width does not follow the content, and scrolling keeps the cursor in view", async () => {
  const { ui, grid, go } = await showGrid(openUiTest(), new SyntheticSource(500, 60))
  await go("2 0 l")
  await go("3 z c")
  await go("3 0 >")
  for (const keys of ["h", "h", "5 l", "$", "0", "9 l", "9 l", "9 l"]) {
    await go(keys)
    assert.equal(ui.terminal.find(valueAt(0, grid.column)) !== null, true, keys)
    assert.ok(grid.column < 20 || grid.column > 22, keys)
  }
})

test("the next grid of a buffer takes the choices, by the name of the columns", async () => {
  const ui = openUiTest()
  const first = await showGrid(ui, new SyntheticSource(500, 5))
  await first.go("4 >")
  await first.go("l")
  await first.go("z c")
  const { choices } = first.grid
  // Another statement: the same columns in another order, and a new one.
  const source = new SyntheticSource(500, 4)
  const [c0, c1, c2, c3] = plainColumns(source)
  assert.ok(c0 && c1 && c2 && c3)
  const second = await showGrid(ui, source, { columns: [c3, c1, c0, c2], choices })
  assert.deepEqual(headerOf(ui), ["c3", "c0", "c2"])
  assert.equal(widthOnScreen(ui, 0, 2), 9)
  assert.equal(second.grid.hiddenCount, 1)

  // A grid without them starts afresh, and choices that hide everything are not followed.
  await showGrid(ui, new SyntheticSource(500, 5))
  assert.deepEqual(headerOf(ui), ["c0", "c1", "c2", "c3", "c4"])
  const only = await showGrid(ui, new SyntheticSource(500, 1), { columns: [c1], choices })
  assert.deepEqual(headerOf(ui), ["c1"])
  assert.equal(only.grid.hiddenCount, 0)
})

test("when the first column is hidden, the cursor starts on the next one", async () => {
  const choices = new ColumnChoices()
  choices.hide("c0")
  const { grid } = await showGrid(openUiTest(), new SyntheticSource(5, 3), { choices })
  assert.equal(grid.column, 1)
})

test("without columns, the keys do nothing", async () => {
  const { ui, grid, go } = await showGrid(openUiTest(), new SyntheticSource(0, 0))
  for (const keys of [">", "<", "z =", "z c", "l", "$"]) {
    await go(keys)
    assert.deepEqual([grid.column, grid.hiddenCount], [0, 0], keys)
  }
  assert.match(ui.screen(), /No rows/)
})

/** The lines of the picker, without its border, its message and its marks. */
function pickerLines(ui: UiTest): string[] {
  const at = ui.terminal.find("╭─ Columns")
  assert.ok(at, "The picker is not open")
  const lines = ui.terminal.screen().slice(at.y + 1)
  const end = lines.findIndex((line) => line.charAt(at.x) !== "│")
  return lines.slice(2, end).map((line) => line.slice(at.x + 1, line.indexOf("│", at.x + 1)).trim())
}

for (const [columns, rows] of sizes) {
  test(`at ${columns}x${rows}, zo lists every column with its type, and shows a hidden one`, async (t) => {
    const source = new SyntheticSource(5, 5)
    const types = ["bigint", "text", "numeric(10,2)", "timestamp with time zone", "text"]
    const { ui, grid, go } = await showGrid(openUiTest({ columns, rows }), source, {
      columns: types.map((type, index) =>
        columnOf(`c${index}`, "text", { primary: false, foreign: false }, type),
      ),
    })
    await go("2 l")
    await go("2 z c")
    await go("z o")
    t.assert.snapshot(ui.screen(), { serializers: [(value: string) => value] })
    assert.deepEqual(pickerLines(ui), [
      "c0  bigint",
      "c1  text",
      "› c2  numeric(10,2)             hidden",
      "c3  timestamp with time zone  hidden",
      "c4  text",
    ])
    await go("j")
    await go("enter")
    assert.deepEqual(headerOf(ui), ["c0", "c1", "c3", "c4"])
    assert.equal(grid.column, 3)
    assert.match(ui.screen(), /1 hidden column · c3/)

    // Escape changes nothing, and a column that is shown is only gone to.
    await go("z o")
    await go("escape")
    assert.deepEqual([grid.column, grid.hiddenCount], [3, 1])
    await go("z o")
    await go("g g")
    await go("enter")
    assert.deepEqual([grid.column, grid.hiddenCount], [0, 1])
  })
}

test("a column shown again keeps the width chosen for it", async () => {
  const { ui, go } = await showGrid(openUiTest(), new SyntheticSource(500, 4))
  await go("7 >")
  await go("z c")
  await go("z o")
  await go("enter")
  // As wide as `r10c0`, and 7 more.
  assert.equal(widthOnScreen(ui, 0, 1), 12)
})

test("the picker starts on the column of the cursor when none is hidden, and can be searched", async () => {
  const { ui, grid, go } = await showGrid(openUiTest(), new SyntheticSource(5, 60))
  await go("4 l")
  await go("z o")
  assert.ok(pickerLines(ui).some((line) => line === "› c4   text"))
  await go("/")
  await go("c 5 7")
  await go("enter")
  await go("enter")
  assert.equal(grid.column, 57)
})

test("a search skips the hidden columns, and looks in one that is shown again", async () => {
  const { ui, grid, go } = await showGrid(openUiTest(), new SyntheticSource(3, 4))
  await go("/ c 2 enter")
  assert.deepEqual([grid.row, grid.column, grid.search.count], [0, 2, 3])
  await go("z c")
  assert.deepEqual([grid.column, grid.search.count], [3, 0])
  assert.match(ui.screen(), /no match · row 1 of 3 · 1 hidden column/)
  await go("n")
  assert.match(ui.screen(), /No row matches "c2". Hidden columns are not/)

  // The second row matches in every column, and the cursor only goes through those shown.
  await go("/ r 1 enter")
  assert.equal(grid.search.count, 3)
  const visited: number[] = []
  for (let match = 0; match < 3; match++) {
    visited.push(grid.column)
    await go("n")
  }
  assert.deepEqual(visited.sort(), [0, 1, 3])

  await go("z o")
  await go("enter")
  assert.deepEqual([grid.column, grid.hiddenCount, grid.search.count], [2, 0, 4])
})
