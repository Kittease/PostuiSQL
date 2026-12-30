import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { openUiTest, type UiTest } from "../../../test/helpers/ui.ts"
import { focusPanel, notify } from "../actions.ts"
import { openSample } from "../demo.ts"
import { modeOf } from "../focus.ts"
import type { Feature } from "../panel.ts"
import { panels } from "../panels/index.ts"
import { darkTheme } from "../theme.ts"
import { Grid, type GridOptions, maxRange } from "./grid.ts"
import { plainColumns, SyntheticSource, valueAt } from "./testing.ts"

const sizes = [
  [80, 24],
  [160, 50],
] as const

interface SelectionTest {
  ui: UiTest
  source: SyntheticSource
  grid: Grid
  /** Presses the keys, written as for a binding, and waits for the rows. */
  go: (keys: string) => Promise<void>
  /** The first value of each selected row, in order. */
  selected: () => Promise<(string | null | undefined)[]>
}

/** The app with a grid in the Results tab, which has the focus. Its first rows are loaded. */
async function open(
  rowCount: number,
  { columns, rows }: { columns?: number; rows?: number } = {},
  options: Partial<GridOptions> = {},
): Promise<SelectionTest> {
  const ui = openUiTest({ columns, rows })
  const source = new SyntheticSource(rowCount, 3)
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
  const selected = async () => (await grid.selectedRows()).map(({ row }) => row[0])
  return { ui, source, grid, go, selected }
}

/** The numbers of the rows whose box is filled on the screen. */
function boxes(ui: UiTest): number[] {
  return [...ui.screen().matchAll(/◼ r(\d+)c0/g)].map(([, row]) => Number(row))
}

/** The first values of rows. */
function valuesOf(...rows: readonly number[]): string[] {
  return rows.map((row) => valueAt(row, 0))
}

/** The numbers from `first` to `last`. */
function span(first: number, last: number): number[] {
  return Array.from({ length: last - first + 1 }, (_, position) => first + position)
}

for (const [columns, rows] of sizes) {
  describe(`at ${columns}x${rows}`, () => {
    for (const [keys, expected, row] of [
      ["space", [0], 1],
      ["space space", [0, 1], 2],
      ["space j space", [0, 2], 3],
      ["space k space", [], 1],
      ["5 space", [0, 1, 2, 3, 4], 5],
      ["j space k 3 space", [2, 3], 4],
      ["V space", [0], 0],
      ["V j j space", [0, 1, 2], 2],
      ["V 2 j space", [0, 1, 2], 2],
      ["5 j V 2 k space", [3, 4, 5], 3],
      ["V 4 j 2 k space", [0, 1, 2], 2],
      ["V j j space 2 j V j space", [0, 1, 2, 4, 5], 5],
      // A range that is only selected in part is selected; one that is, no longer.
      ["j space g g V j j space", [0, 1, 2], 2],
      ["V 4 j space k V 2 k space", [0, 4], 1],
      // While it is not ended, the range is selected too.
      ["V j j", [0, 1, 2], 2],
      ["space 2 j V j", [0, 3, 4], 4],
      ["V j j k", [0, 1], 1],
      ["V j j escape", [], 2],
      ["V j j V", [], 2],
      ["5 space V j escape", [0, 1, 2, 3, 4], 6],
      ["5 space escape", [], 5],
      ["V j space escape", [], 1],
    ] as const) {
      test(`${keys} selects ${expected.length === 0 ? "nothing" : expected.join(", ")}`, async () => {
        const { ui, grid, go, selected } = await open(500, { columns, rows })
        await go(keys)
        assert.deepEqual(boxes(ui), expected)
        assert.equal(grid.selectedCount, expected.length)
        assert.deepEqual(await selected(), valuesOf(...expected))
        assert.equal(grid.row, row)
        const footer = expected.length === 0 ? "" : ` · ${expected.length} selected`
        assert.ok(ui.screen().includes(` row ${row + 1}${footer} · c0 text · 0 ms ─╯`), ui.screen())
      })
    }

    test("the selection survives scrolling away and back", async () => {
      for (const key of [undefined, [0]]) {
        const { ui, source, grid, go, selected } = await open(50_000, { columns, rows }, { key })
        await go("j 2 space 2 j V j space")
        const expected = [1, 2, 5, 6]
        // Far enough for the first rows to be forgotten, and read again.
        for (let row = 0; row < 40_000; row += 200) {
          grid.goToRow(row)
          ui.app.redraw()
          await ui.settle()
        }
        assert.equal(grid.rowAt(1), undefined)
        assert.deepEqual(boxes(ui), [])
        assert.match(ui.screen(), / · 4 selected · /)
        assert.deepEqual(await selected(), valuesOf(...expected))
        await go("g g")
        assert.equal(source.offsets.filter((offset) => offset === 0).length, 2)
        assert.deepEqual(boxes(ui), expected)
        assert.equal(grid.selectedCount, 4)
      }
    })

    test("the header box selects every loaded row, or none", async () => {
      const { ui, grid, go, selected } = await open(5000, { columns, rows })
      const header = () => /([◻◼]) c0/.exec(ui.screen())?.[1]
      assert.equal(header(), "◻")
      await go("ctrl+a")
      assert.equal(header(), "◼")
      assert.equal(grid.selectedCount, 200)
      assert.deepEqual(await selected(), valuesOf(...span(0, 199)))
      await go("space")
      assert.equal(header(), "◻")
      assert.equal(grid.selectedCount, 199)
      await go("V ctrl+a")
      assert.deepEqual([header(), grid.selectedCount, grid.isSelectingRange], ["◼", 200, false])
      // Rows that are loaded later are not selected.
      await go("1 9 9 G")
      assert.deepEqual([header(), grid.selectedCount], ["◻", 200])
      await go("ctrl+a")
      assert.deepEqual([header(), grid.selectedCount], ["◼", 400])
      await go("ctrl+a")
      assert.deepEqual([header(), grid.selectedCount], ["◻", 0])
      assert.deepEqual(boxes(ui), [])
    })
  })
}

test("the mode is visual while a range is selected, and only in the grid", async () => {
  const { ui, go } = await open(500)
  assert.match(ui.screen(), / NORMAL .*\n i edit · o new · dd delete · Space select · /)
  await go("V")
  assert.match(ui.screen(), / VISUAL .*\n dd delete · Space select · Esc cancel/)
  // Something that is drawn over the panels, and takes the keys, is not in the mode of the grid.
  const over: Feature = { focus: () => ({ component: "over", modal: true }) }
  assert.equal(modeOf(ui.app.state, panels, [over]), "normal")
  assert.equal(modeOf(ui.app.state, panels, [{ focus: () => null }]), "visual")
  ui.update((state) => focusPanel(state, "profiles"))
  assert.match(ui.screen(), / NORMAL /)
  ui.press("j")
  assert.equal(ui.app.state.profiles.list.cursor, 1)
  ui.update((state) => focusPanel(state, "results"))
  await go("j space")
  assert.match(ui.screen(), / NORMAL /)
})

test("Escape dismisses an error before it clears the selection", async () => {
  const { ui, grid, go } = await open(500)
  await go("2 space")
  ui.update((state) => notify(state, "The rows could not be copied.", "error"))
  assert.match(ui.screen(), /The rows could not be copied\..*\n.*Esc dismiss/)
  await go("escape")
  assert.doesNotMatch(ui.screen(), /could not be copied|Esc dismiss/)
  assert.equal(grid.selectedCount, 2)
  ui.update((state) => notify(state, "Copied 2 rows."))
  await go("escape")
  assert.equal(grid.selectedCount, 0)
  assert.match(ui.screen(), /Copied 2 rows\./)
  await go("escape")
  assert.doesNotMatch(ui.screen(), /Copied/)
})

test("a search extends the range, and Escape clears its highlights first", async () => {
  const { ui, grid, go, selected } = await open(500)
  await go("j V / 3 c 0 enter")
  assert.equal(grid.isSelectingRange, true)
  assert.deepEqual(await selected(), valuesOf(1, 2, 3))
  await go("n n n")
  assert.equal(grid.row, 33)
  await go("N space")
  assert.equal(grid.selectedCount, 23)
  // The rows 3, 13, 23 and so on, up to 193 in the first 200.
  assert.match(ui.screen(), /match 3 of 20 in 200 loaded rows/)
  await go("escape")
  assert.deepEqual([grid.search.pattern, grid.selectedCount], ["", 23])
  assert.match(ui.screen(), /row 24 · 23 selected · c0/)
  await go("escape")
  assert.equal(grid.selectedCount, 0)
})

test("a search that is cancelled gives the range back as it was", async () => {
  const { ui, grid, go } = await open(500)
  await go("V 2 j / r 9 c 0")
  assert.equal(grid.selectedCount, 10)
  assert.match(ui.screen(), / COMMAND /)
  await go("escape")
  assert.deepEqual([grid.selectedCount, grid.isSelectingRange], [3, true])
})

test("the command line takes the keys, and gives the range back when it closes", async () => {
  const { ui, grid, go } = await open(500)
  await go("V 2 j : V space j")
  assert.match(ui.screen(), / COMMAND /)
  assert.match(ui.screen(), /:V j/)
  assert.deepEqual([grid.row, grid.selectedCount, grid.isSelectingRange], [2, 3, true])
  await go("escape")
  assert.match(ui.screen(), / VISUAL /)
  await go("j")
  assert.deepEqual([grid.selectedCount, grid.isSelectingRange], [4, true])
})

test("rows stay selected when the column of their key is hidden", async () => {
  const { ui, go, selected } = await open(5, {}, { key: [0] })
  await go("space space z c")
  assert.deepEqual(await selected(), valuesOf(0, 1))
  assert.match(ui.screen(), /row 3 of 5 · 2 selected · 1 hidden column · c1/)
})

test("every move of the cursor extends the range", async () => {
  for (const [keys, last] of [
    ["down", 1],
    ["1 2 G", 11],
    ["ctrl+d", 5],
    ["ctrl+f ctrl+u", 6],
    ["pagedown", 11],
    ["l $ 0 h", 0],
    ["G", 499],
    ["G g g", 0],
  ] as const) {
    const { grid, go } = await open(500)
    await go(`V ${keys} space`)
    assert.equal(grid.selectedCount, last + 1, keys)
  }
})

test("a re-run clears the selection, and leaves the visual mode", async () => {
  const ui = openUiTest()
  const run = async () => {
    ui.app.run(() => openSample(ui.app))
    await ui.settle()
  }
  await run()
  ui.press("3", "space", "V", "j")
  assert.equal(ui.app.state.grid?.selectedCount, 5)
  assert.match(ui.screen(), / VISUAL /)
  await run()
  assert.equal(ui.app.state.grid?.selectedCount, 0)
  assert.match(ui.screen(), / NORMAL /)
  assert.doesNotMatch(ui.screen(), /◼|selected/)
})

test("a row with a key stays selected when rows before it are removed", async () => {
  const { ui, source, grid, go, selected } = await open(50_000, {}, { key: [0] })
  await go("4 j 2 space")
  source.removed = 3
  source.rowCount -= 3
  for (let row = 0; row < 40_000; row += 200) {
    grid.goToRow(row)
    ui.app.redraw()
    await ui.settle()
  }
  await go("g g")
  // They are now the rows 1 and 2, with the same values.
  assert.deepEqual(boxes(ui), [4, 5])
  assert.deepEqual(await selected(), valuesOf(4, 5))
  assert.deepEqual(
    (await grid.selectedRows()).map(({ index }) => index),
    [1, 2],
  )
  await go("j space")
  assert.deepEqual(boxes(ui), [5])
})

describe("rows that are not loaded", () => {
  test("can be selected, and are read when they are needed", async () => {
    const { ui, source, grid, go, selected } = await open(5000, {}, { key: [0] })
    await go("j V 9 9 9 j space")
    assert.equal(grid.selectedCount, 1000)
    const asked = source.offsets.length
    assert.deepEqual(await selected(), valuesOf(...span(1, 1000)))
    assert.deepEqual(source.offsets.slice(asked).toSorted(), [200, 400, 600])
    // They are known from then on.
    await selected()
    assert.equal(source.offsets.length, asked + 3)
    await go("5 0 0 G")
    assert.equal(boxes(ui).length, 11)
    await go("space")
    assert.equal(grid.selectedCount, 999)
  })

  test("show their box before their values", async () => {
    const { ui, source } = await open(5000)
    source.pause()
    ui.press("1", "0", "0", "0", "G", "2", "space")
    assert.equal(ui.screen().match(/◼ …/g)?.length, 2)
    assert.doesNotMatch(ui.screen(), /◻ …/)
    source.resume()
    await ui.settle()
    assert.deepEqual(boxes(ui), [999, 1000])
  })

  test("are not selected past the end", async () => {
    const { ui, grid, go, selected } = await open(205)
    ui.press("2", "0", "1", "G", "9", "0", "space")
    await ui.settle()
    assert.equal(grid.rowCount, 205)
    assert.equal(grid.selectedCount, 5)
    assert.match(ui.screen(), /row 205 of 205 · 5 selected/)
    assert.deepEqual(await selected(), valuesOf(200, 201, 202, 203, 204))
    await go("space")
    assert.equal(grid.selectedCount, 4)
  })

  test("reading them can be cancelled, or fail, and the selection stays", async () => {
    const { source, grid, go, selected } = await open(5000)
    await go("9 0 0 space")
    source.failNext(new Error("The server closed the connection."))
    await assert.rejects(grid.selectedRows(), /The server closed the connection\./)
    source.pause()
    const controller = new AbortController()
    const reading = grid.selectedRows(controller.signal)
    controller.abort()
    await assert.rejects(reading)
    source.resume()
    assert.equal(grid.selectedCount, 900)
    assert.equal((await selected()).length, 900)
  })
})

test("a range that is too long is refused with a message, and can still be shortened", async () => {
  const { ui, grid, go } = await open(1_000_000)
  await go("V G")
  assert.equal(grid.selectedCount, 1_000_000)
  await go("space")
  assert.match(ui.screen(), /Too many rows: select at most 10,000\. *\n/)
  await assert.rejects(grid.selectedRows(), /Too many rows: select at most 10,000\./)
  await go(`${[...String(maxRange)].join(" ")} G space`)
  assert.equal(grid.selectedCount, maxRange)
  assert.equal(grid.isSelectingRange, false)
  await go("escape 1 0 0 0 1 space")
  assert.equal(grid.selectedCount, 0)
})

test("nothing is selected while G counts the rows, since the cursor is not there yet", async () => {
  const { ui, source, grid, selected } = await open(5000)
  source.pause()
  ui.press("V", "G", "space")
  assert.match(ui.screen(), /Wait until the rows are counted\. *\n/)
  assert.equal(grid.isSelectingRange, true)
  await assert.rejects(grid.selectedRows(), /Wait until the rows are counted/)
  ui.press("escape", "space", "V")
  assert.equal(grid.selectedCount, 0)
  assert.equal(grid.isSelectingRange, false)
  source.resume()
  await ui.settle()
  assert.equal(grid.row, 4999)
  ui.press("space")
  assert.deepEqual(await selected(), valuesOf(4999))
})

test("without rows, every key of the selection does nothing", async () => {
  const { ui, grid, go, selected } = await open(0)
  for (const keys of ["space", "5 space", "V", "j", "space", "ctrl+a", "V", "escape", "escape"]) {
    await go(keys)
    assert.equal(grid.selectedCount, 0, keys)
    assert.deepEqual(await selected(), [], keys)
  }
  assert.match(ui.screen(), /◻ c0/)
})

test("a selected row is shown with the background of the selection", async () => {
  const { ui, go } = await open(50)
  await go("2 space")
  const at = ui.terminal.find("◼ r1c0")
  assert.ok(at)
  assert.equal(ui.terminal.cell(at.x, at.y).bg, darkTheme.selection)
  assert.equal(ui.terminal.cell(at.x, at.y).fg, darkTheme.focus)
  assert.equal(ui.terminal.cell(at.x + 2, at.y).bg, darkTheme.selection)
  assert.equal(ui.terminal.cell(at.x, at.y + 1).bg, darkTheme.currentRow)
})

test("reading the rows again keeps the cursor, and selects nothing", async () => {
  const { ui, source, grid, go, selected } = await open(50)
  await go("4 0 j")
  await go("2 space")
  await go("V")
  source.rowCount = 30
  ui.update(() => grid.refresh((row) => row))
  await ui.settle()
  assert.equal(grid.selectedCount, 0)
  assert.equal(grid.isSelectingRange, false)
  assert.deepEqual(await selected(), [])
  assert.equal(grid.row, 29)
})
