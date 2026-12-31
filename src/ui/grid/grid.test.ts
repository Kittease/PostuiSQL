import assert from "node:assert/strict"
import { globSync, readFileSync } from "node:fs"
import { dirname, relative, resolve, sep } from "node:path"
import { describe, test } from "node:test"
import { fileURLToPath } from "node:url"
import { openUiTest, shownTheme, type UiTest } from "../../../test/helpers/ui.ts"
import type { Value } from "../../core/index.ts"
import { focusPanel, toggleZoom } from "../actions.ts"
import { themes } from "../theme.ts"
import { type CellRenderer, cellRenderer } from "./cells.ts"
import { columnOf, type GridColumn } from "./columns.ts"
import { fitRows, Grid, type GridOptions } from "./grid.ts"
import { plainColumns, SyntheticSource, valueAt } from "./testing.ts"

// Update the snapshots with: node --test --test-update-snapshots src/ui/grid/grid.test.ts
const asText = { serializers: [(value: string) => value] }

const drawCell = cellRenderer("NULL")

const sizes = [
  [80, 24],
  [160, 50],
] as const

interface GridTest {
  ui: UiTest
  source: SyntheticSource
  grid: Grid
  /** Presses the keys, written as for a binding, and waits for the rows. */
  go: (keys: string) => Promise<void>
}

/** The app with a grid in the Results tab, which has the focus. Its first rows are awaited. */
function openGrid(
  source: SyntheticSource,
  { columns, rows }: { columns?: number; rows?: number } = {},
  options: Partial<GridOptions> = {},
): GridTest {
  const ui = openUiTest({ columns, rows })
  const { run } = ui.app
  const grid = new Grid({ source, columns: plainColumns(source), windowSize: 200, run, ...options })
  ui.update((state) => {
    state.grid = grid
    focusPanel(state, "results")
  })
  const go = async (keys: string) => {
    ui.press(...keys.split(" "))
    await ui.settle()
  }
  return { ui, source, grid, go }
}

/** The row that the first value of a row of `SyntheticSource` tells. */
const rowOf = (first: Value | undefined) => Number(/^r(\d+)/.exec(first ?? "")?.[1])

/** The text painted as the cell under the cursor, or null when it is not on the screen. */
function cursorText({ terminal }: UiTest): string | null {
  const { columns, rows } = terminal.frame.rect
  let text = ""
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < columns; x++) {
      const cell = terminal.cell(x, y)
      text += cell.bg === shownTheme.cursor ? cell.text : ""
    }
  }
  return text === "" ? null : text.trim()
}

function assertCursor({ ui, grid }: GridTest, row: number, column: number, message = ""): void {
  assert.deepEqual([grid.row, grid.column], [row, column], message)
  assert.equal(cursorText(ui), valueAt(row, column), message)
}

for (const [columns, rows] of sizes) {
  describe(`at ${columns}x${rows}`, () => {
    test("only visible cells are drawn, and only the windows around are requested", async (t) => {
      let calls = 0
      const cell: CellRenderer = (value, column, theme) => {
        calls++
        return drawCell(value, column, theme)
      }
      const source = new SyntheticSource(1_000_000, 60)
      const { ui, go } = openGrid(source, { columns, rows }, { cell })
      assert.equal(calls, 0)
      await ui.settle()
      t.assert.snapshot(ui.screen(), asText)
      assert.deepEqual(source.offsets, [0])

      for (const keys of ["", "3 0 0 0 j", "2 0 l", "G", "$", "h", "g g", "0"]) {
        if (keys !== "") {
          await go(keys)
        }
        calls = 0
        ui.update(() => {})
        const shown = ui.terminal.screen()
        const lines = shown.filter((line) => /r\d+c\d+/.test(line))
        const header = shown.find((line) => line.includes("◻ c")) ?? ""
        const visible = header.match(/\bc\d*…?|…/g)?.length ?? 0
        assert.ok(lines.length > 5 && visible > 3, keys)
        const most = lines.length * (visible + 1)
        assert.ok(calls >= lines.length * visible && calls <= most, `${keys}: ${calls} of ${most}`)
      }
      // Around the first rows, row 3000 and the last ones, and nothing in between.
      const allowed = [0, 200, 2800, 3000, 3200, 999_600, 999_800]
      assert.deepEqual(
        source.offsets.filter((offset) => !allowed.includes(offset)),
        [],
      )
      assert.equal(new Set(source.offsets).size, source.offsets.length)
    })

    test("the cursor cell is in view after every move", async () => {
      const opened = openGrid(new SyntheticSource(5000, 60), { columns, rows })
      await opened.ui.settle()
      let row = 0
      let column = 0
      const moves: readonly (readonly [keys: string, down: number, right: number])[] = [
        ["j", 1, 0],
        ["1 7 j", 17, 0],
        ["l", 0, 1],
        ["9 l", 0, 9],
        ["k", -1, 0],
        ["2 2 l", 0, 22],
        ["1 2 0 0 j", 1200, 0],
        ["5 h", 0, -5],
        ["9 0 0 k", -900, 0],
        ["down", 1, 0],
        ["up", -1, 0],
        ["right", 0, 1],
        ["left", 0, -1],
        ["9 9 h", 0, -99],
        ["9 9 l", 0, 99],
        ["9 9 9 9 9 k", -99_999, 0],
        ["9 9 9 9 9 9 9 9 9 j", 999_999_999, 0],
      ]
      for (const [keys, down, right] of moves) {
        await opened.go(keys)
        row = Math.max(0, Math.min(row + down, 4999))
        column = Math.max(0, Math.min(column + right, 59))
        assertCursor(opened, row, column, keys)
      }
    })

    test("the cursor cell is in view after every resize", async () => {
      const opened = openGrid(new SyntheticSource(5000, 60), { columns, rows })
      for (const keys of ["4 0 j", "2 5 l", "G", "$"]) {
        await opened.go(keys)
        const { row, column } = opened.grid
        for (const [width, height] of [
          [60, 16],
          [200, 60],
          [61, 40],
          [20, 5],
          [300, 16],
          [columns, rows],
        ] as const) {
          opened.ui.terminal.resize(width, height)
          await opened.ui.settle()
          if (width >= 60) {
            assertCursor(opened, row, column, `${keys} at ${width}x${height}`)
          }
        }
        opened.ui.update(toggleZoom)
        await opened.ui.settle()
        assertCursor(opened, row, column, `${keys}, zoomed`)
        opened.ui.update(toggleZoom)
      }
    })

    test("G requests the last window and lands on the last row", async () => {
      const opened = openGrid(new SyntheticSource(1_000_000, 60), { columns, rows })
      await opened.ui.settle()
      await opened.go("G")
      assertCursor(opened, 999_999, 0)
      assert.deepEqual(opened.source.offsets, [0, 999_800])
      assert.equal(opened.source.counts, 1)
      assert.match(opened.ui.screen(), /row 1000000 of 1000000 · c0 text · 0 ms ─╯/)
      // The last row is on the last line of the panel.
      const at = opened.ui.terminal.find(valueAt(999_999, 0))
      assert.equal(at?.y, rows - 4)
    })
  })
}

test("for any size, the row of the cursor is in view and no place is left empty", () => {
  for (const count of [null, 1, 7, 30]) {
    for (const page of [1, 6, 40]) {
      for (let cursor = 0; cursor < (count ?? 50); cursor++) {
        for (const top of [0, 3, cursor, 60]) {
          const first = fitRows(top, cursor, count, page)
          const where = JSON.stringify({ count, page, cursor, top })
          assert.ok(first >= 0 && first <= cursor && cursor < first + page, where)
          if (count !== null) {
            assert.ok(first === 0 || first + page <= count, where)
          }
        }
      }
    }
  }
})

test("gg, G, 0 and $ go to the ends, and to the row of a count", async () => {
  const opened = openGrid(new SyntheticSource(500, 60))
  await opened.ui.settle()
  for (const [keys, row, column] of [
    ["$", 0, 59],
    ["G", 499, 59],
    ["0", 499, 0],
    ["g g", 0, 0],
    ["4 2 G", 41, 0],
    ["1 0 g g", 9, 0],
    ["9 9 9 G", 499, 0],
    ["1 G", 0, 0],
    ["end", 0, 59],
    ["home", 0, 0],
  ] as const) {
    await opened.go(keys)
    assertCursor(opened, row, column, keys)
  }
})

test("Ctrl+d, u, f and b move the cursor and the rows by half a page or a page", async () => {
  // At 80x24 the panel shows 11 rows.
  const opened = openGrid(new SyntheticSource(1000, 3))
  await opened.ui.settle()
  const top = () => /◻ r(\d+)c0/.exec(opened.ui.screen())?.[1]
  assert.equal(opened.ui.screen().match(/◻ r\d+c0/g)?.length, 11)
  await opened.go("2 j")
  for (const [keys, row, first] of [
    ["ctrl+d", 7, 5],
    ["ctrl+f", 18, 16],
    ["2 ctrl+d", 29, 27],
    ["ctrl+u", 24, 22],
    ["ctrl+b", 13, 11],
    ["pagedown", 24, 22],
    ["pageup", 13, 11],
    ["9 ctrl+b", 0, 0],
    ["9 9 9 ctrl+f", 999, 989],
    ["ctrl+u", 994, 984],
  ] as const) {
    await opened.go(keys)
    assertCursor(opened, row, 0, keys)
    assert.equal(top(), String(first), keys)
  }
})

test("rows that are not loaded have placeholders, and keys work meanwhile", async () => {
  const opened = openGrid(new SyntheticSource(5000, 3))
  const { ui, source } = opened
  source.pause()
  await Promise.resolve()
  ui.press("1", "0", "0", "0", "j")
  assert.equal(opened.grid.row, 1000)
  assert.equal(cursorText(ui), "…")
  assert.match(ui.screen(), /│ {5}… +… +… +│/)
  assert.doesNotMatch(ui.screen(), /◻ …/)
  ui.press("k", "l")
  assert.deepEqual([opened.grid.row, opened.grid.column], [999, 1])
  source.resume()
  await ui.settle()
  assertCursor(opened, 999, 1)
})

test("moving while G counts the rows gives the count up", async () => {
  const opened = openGrid(new SyntheticSource(5000, 3))
  const { ui, source, grid } = opened
  await ui.settle()
  source.pause()
  ui.press("G")
  assert.equal(grid.row, 0)
  assert.match(ui.screen(), /row 1 · counting the rows… · c0/)
  ui.press("j")
  assert.doesNotMatch(ui.screen(), /counting/)
  source.resume()
  await ui.settle()
  assertCursor(opened, 1, 0)
  await opened.go("G")
  assertCursor(opened, 4999, 0)
})

test("a failure is in the status line, and the next move tries again", async () => {
  const source = new SyntheticSource(5000, 3)
  source.failNext(new Error("The server closed the connection."))
  const opened = openGrid(source)
  await opened.ui.settle()
  assert.match(opened.ui.screen(), /The server closed the connection\./)
  assert.deepEqual(source.offsets, [0])
  await opened.go("j")
  assertCursor(opened, 1, 0)
})

describe("the header", () => {
  const columns: GridColumn[] = [
    columnOf("id", "number", { primary: true, foreign: false }),
    { ...columnOf("customer", "text", { primary: false, foreign: true }), sort: "ascending" },
    columnOf("a_name_that_is_far_too_long_for_a_column", "text", { primary: false, foreign: true }),
    { ...columnOf("at", "text", { primary: false, foreign: false }), sort: "descending" },
  ]

  test("stays in place, with the keys and the order of the rows", async () => {
    const opened = openGrid(new SyntheticSource(500, 4), { columns: 160, rows: 50 }, { columns })
    const { ui } = opened
    await ui.settle()
    const header = / id pk {2}customer fk ▲ {2}a_name_that_is_far_too_l… fk {2}at ▼/
    assert.match(ui.screen(), header)
    const before = ui.terminal.find("customer fk")
    await opened.go("G")
    assert.match(ui.screen(), header)
    assert.equal(ui.terminal.find("customer fk")?.y, before?.y)
  })

  test("shows the column of the cursor, while the panel has the focus", async () => {
    const { ui, go } = openGrid(new SyntheticSource(5, 4), {}, { columns })
    await go("l")
    const at = ui.terminal.find("customer fk")
    assert.ok(at)
    assert.equal(ui.terminal.cell(at.x, at.y).fg, shownTheme.focus)
    ui.update((state) => focusPanel(state, "sql"))
    assert.equal(ui.terminal.cell(at.x, at.y).fg, shownTheme.text)
    assert.equal(cursorText(ui), null)
    assert.equal(ui.terminal.cell(at.x, at.y + 1).bg, shownTheme.selection)
  })
})

test("columns are as wide as what is in view, up to a limit, and do not shrink", async () => {
  const widths: Record<number, string> = { 0: "short", 20: "a longer value", 40: "x".repeat(100) }
  const cell: CellRenderer = (value, column, theme) => {
    const row = Number(/^r(\d+)/.exec(value ?? "")?.[1])
    return drawCell(column.name === "c0" ? (widths[row] ?? "") : value, column, theme)
  }
  const { ui, go } = openGrid(new SyntheticSource(200, 2), {}, { cell })
  await ui.settle()
  const second = () => (ui.terminal.find("c1")?.x ?? 0) - (ui.terminal.find("c0")?.x ?? 0)
  assert.equal(second(), 5 + 2)
  await go("2 0 j")
  assert.equal(second(), 14 + 2)
  await go("4 1 G")
  assert.equal(second(), 28 + 2)
  assert.match(ui.screen(), / x{27}… {2}r40c1/)
  await go("g g")
  assert.equal(second(), 28 + 2)
})

test("the gutter shows marks that differ without colour, and selected rows", async () => {
  const marks = ["new", "changed", "deleted", null] as const
  const { ui } = openGrid(
    new SyntheticSource(5, 2),
    {},
    { changes: ([first]) => ({ mark: marks[rowOf(first)] ?? null, overlay: new Map() }) },
  )
  await ui.settle()
  ui.press("j", "space", "g", "g")
  for (const [row, line, color] of [
    // Without a box: a new row cannot be selected.
    [0, "+   r0c0", shownTheme.added],
    [1, "~ ◼ r1c0", shownTheme.changed],
    [2, "- ◻ r2c0", shownTheme.removed],
    [3, "  ◻ r3c0", null],
  ] as const) {
    const at = ui.terminal.find(line)
    assert.ok(at, line)
    if (color !== null) {
      assert.equal(ui.terminal.cell(at.x, at.y).fg, color, line)
    }
    const { bg } = ui.terminal.cell(at.x + 1, at.y)
    const expected = [shownTheme.currentRow, shownTheme.selection][row] ?? shownTheme.background
    assert.equal(bg, expected, line)
  }
})

test("a queued value is drawn in place of the one that was read, bold and in its colour", async () => {
  const wide = "w".repeat(20)
  const overlays = [
    new Map([[1, { kind: "value", value: wide }]]),
    new Map([[1, { kind: "value", value: null }]]),
    new Map([[1, { kind: "default" }]]),
  ] as const
  const { ui } = openGrid(
    new SyntheticSource(5, 3),
    {},
    {
      changes: ([first]) => {
        const overlay = overlays[rowOf(first)]
        return { mark: overlay === undefined ? null : "changed", overlay: overlay ?? new Map() }
      },
    },
  )
  await ui.settle()
  for (const line of [
    `~ ◻ r0c0  ${wide}  r0c2`,
    "~ ◻ r1c0  NULL                  r1c2",
    "~ ◻ r2c0  DEFAULT               r2c2",
    "  ◻ r3c0  r3c1                  r3c2",
  ]) {
    const at = ui.terminal.find(line)
    assert.ok(at, line)
    const { terminal } = ui
    const color = line.startsWith("~") ? shownTheme.changed : shownTheme.text
    assert.equal(terminal.cell(at.x + 10, at.y).fg, color, line)
    assert.equal(terminal.cell(at.x + 32, at.y).fg, shownTheme.text, line)
  }
  assert.doesNotMatch(ui.screen(), /r[012]c1/)
})

test("a result without rows, or without columns, says so and takes every key", async () => {
  for (const source of [new SyntheticSource(0, 3), new SyntheticSource(0, 0)]) {
    const { ui, grid, go } = openGrid(source)
    await ui.settle()
    assert.match(ui.screen(), /No rows/)
    assert.match(ui.screen(), /row 0 of 0/)
    for (const keys of ["j", "G", "$", "k", "ctrl+d", "l", "g g"]) {
      await go(keys)
      assert.equal(grid.row, 0, keys)
      assert.ok(grid.column === 0 || grid.column < source.fields.length, keys)
    }
  }
})

test("NULL, control characters, wide characters and long text keep the columns aligned", async () => {
  const values = [null, "a\nb\tc", "漢字", "e\u0301te", "x".repeat(1_000_000)]
  const cell: CellRenderer = (value, column, theme) => {
    const row = Number(/^r(\d+)/.exec(value ?? "")?.[1])
    return drawCell(column.name === "c0" ? (values[row] ?? null) : value, column, theme)
  }
  const { ui } = openGrid(new SyntheticSource(5, 2), {}, { cell })
  await ui.settle()
  assert.match(ui.screen(), /◻ NULL /)
  assert.match(ui.screen(), /◻ a\\nb\\tc /)
  const columns = [0, 1, 2, 3, 4].map((row) => ui.terminal.find(valueAt(row, 1))?.x)
  assert.equal(new Set(columns).size, 1)
})

test("no text of the grid has the colour of its background, in any theme", async () => {
  const { ui } = openGrid(
    new SyntheticSource(50, 9),
    {},
    { changes: ([first]) => ({ mark: rowOf(first) % 2 === 0 ? "new" : null, overlay: new Map() }) },
  )
  await ui.settle()
  ui.press("space", "2", "j", "space", "2", "j", "space", "k")
  for (const theme of Object.values(themes)) {
    for (const focus of ["results", "sql"] as const) {
      ui.update((state) => {
        state.theme = theme
        focusPanel(state, focus)
      })
      for (let y = 0; y < 24; y++) {
        for (let x = 0; x < 80; x++) {
          const { text, fg, bg } = ui.terminal.cell(x, y)
          assert.ok(text.trim() === "" || fg !== bg || fg === "default", `${text} at ${x},${y}`)
        }
      }
    }
  }
})

test("the keys of the grid only work while its tab is shown", async () => {
  const { grid, go } = openGrid(new SyntheticSource(50, 3))
  await go("]")
  await go("j")
  assert.equal(grid.row, 0)
  await go("[")
  await go("j")
  assert.equal(grid.row, 1)
})

test("the grid imports nothing about SQL, connections or services", () => {
  const root = fileURLToPath(new URL(".", import.meta.url))
  const files = globSync("*.ts", { cwd: root }).filter((file) => !/test(ing)?\.ts$/.test(file))
  assert.ok(files.length >= 6)
  const allowed = ["DataSource", "Row", "Value", "defaultSettings", "visible"]
  for (const file of files) {
    const source = readFileSync(resolve(root, file), "utf8")
    for (const [, names = "", target = ""] of source.matchAll(
      /(?:import|export)\s+(?:type\s+)?(?:\{([^}]*)\}|\*)\s*from\s+"(.+?)"/g,
    )) {
      if (!target.startsWith(".")) {
        assert.equal(target, "tui", file)
        continue
      }
      const path = relative(resolve(root, "../.."), resolve(root, dirname(file), target))
      const [folder = "", inner] = path.split(sep)
      // The kinds of values are the only thing it knows of PostgreSQL.
      const kinds = folder === "pg" && inner === "types" && names.trim() === "ValueKind"
      assert.ok(folder === "ui" || folder === "core" || kinds, `${file} imports ${target}`)
      if (folder === "core") {
        for (const name of names.split(",").map((one) => one.replace("type ", "").trim())) {
          assert.ok(allowed.includes(name), `${file} imports ${name}`)
        }
      }
    }
    assert.doesNotMatch(source, /\.sql\b|\bconnections?\s*[.(]|\bservices\b/, file)
  }
})
