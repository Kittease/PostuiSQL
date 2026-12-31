import assert from "node:assert/strict"
import { test } from "node:test"
import { parsePanelLayout, writePanelLayout } from "../core/index.ts"
import { arrangeMain, type LayoutInput, layoutIn, layoutOf, minimumSize } from "./layout.ts"
import { mainPanels, type PanelId, sidebarPanels } from "./state.ts"

const input: LayoutInput = {
  focus: "profiles",
  expanded: "profiles",
  zoomed: false,
  contentRows: () => 0,
}

function place(columns: number, rows: number, changes: Partial<LayoutInput> = {}) {
  const layout = layoutOf({ x: 0, y: 0, columns, rows }, { ...input, ...changes })
  assert.ok(layout)
  return layout
}

function rowsOf(id: PanelId, columns: number, rows: number, changes: Partial<LayoutInput>) {
  return place(columns, rows, changes).panels.find((panel) => panel.id === id)?.rect.rows
}

test("the panels cover the work area once, at every size", () => {
  for (let columns = minimumSize.columns; columns <= 200; columns += 7) {
    for (let rows = minimumSize.rows; rows <= 70; rows++) {
      for (const expanded of sidebarPanels) {
        const { panels, status, hints } = place(columns, rows, { expanded })
        assert.deepEqual(
          panels.map((panel) => panel.id),
          [...sidebarPanels, ...mainPanels],
        )
        const covered = new Set<number>()
        let cells = 0
        for (const { id, rect } of panels) {
          assert.ok(rect.rows >= 3 && rect.columns >= 26, `${id} at ${columns}x${rows}`)
          cells += rect.rows * rect.columns
          for (let y = rect.y; y < rect.y + rect.rows; y++) {
            covered.add(y * 1000 + rect.x)
            covered.add(y * 1000 + rect.x + rect.columns - 1)
          }
        }
        assert.equal(cells, columns * (rows - 2))
        assert.equal(covered.size, 4 * (rows - 2))
        assert.deepEqual([status.y, hints.y], [rows - 2, rows - 1])
      }
    }
  }
})

test("a screen smaller than the minimum has no layout", () => {
  const { columns, rows } = minimumSize
  assert.equal(layoutOf({ x: 0, y: 0, columns: columns - 1, rows }, input), null)
  assert.equal(layoutOf({ x: 0, y: 0, columns, rows: rows - 1 }, input), null)
})

test("on a tall screen, the profiles take the rows they need, up to a quarter", () => {
  assert.equal(rowsOf("profiles", 160, 50, { contentRows: () => 1 }), 3)
  assert.equal(rowsOf("profiles", 160, 50, { contentRows: () => 5 }), 7)
  assert.equal(rowsOf("profiles", 160, 50, { contentRows: () => 90 }), 12)
})

test("the SQL panel grows with the statement, up to two fifths of the height", () => {
  assert.equal(rowsOf("sql", 160, 50, { contentRows: () => 2 }), 8)
  assert.equal(rowsOf("sql", 160, 50, { contentRows: () => 12 }), 14)
  assert.equal(rowsOf("sql", 160, 50, { contentRows: () => 90 }), 19)
  assert.equal(rowsOf("sql", 60, 16, { contentRows: () => 90 }), 5)
})

test("the sizes that the user chose leave every panel its least size, at every size", () => {
  for (let columns = minimumSize.columns; columns <= 200; columns += 7) {
    for (let rows = minimumSize.rows; rows <= 70; rows += 3) {
      for (const wanted of [1, 30, 999]) {
        const layout = parsePanelLayout(`(1/2/3/4):${wanted} | 5:${wanted}/6`)
        for (const { id, rect } of place(columns, rows, { layout }).panels) {
          const least = id === "sql" ? 5 : id === "results" ? 7 : 3
          assert.ok(rect.rows >= least && rect.columns >= 26, `${id} at ${columns}x${rows}`)
        }
      }
    }
  }
})

test("what a room is too small for is stacked there, or else shown as the built-in layout", () => {
  const shownAt = (line: string, columns: number, rows: number) =>
    writePanelLayout(layoutIn({ x: 0, y: 0, columns, rows }, parsePanelLayout(line), []))
  for (const [line, columns, rows, expected] of [
    ["1/2/3/4 | 5:50 | 6", 86, 12, "1/2/3/4 | 5:50 | 6"],
    ["1/2/3/4 | 5:50 | 6", 85, 12, "1/2/3/4 | 5/6"],
    ["(1/2/3/4):40 | 6 | 5", 85, 12, "(1/2/3/4):40 | 6/5"],
    ["5 | 6", 60, 12, "5 | 6"],
    ["1 | 2 | 5 | 6", 111, 12, "1 | 2 | 5/6"],
    ["1 | 2 | 5 | 6", 85, 12, "1/2/3/4 | 5/6"],
    ["1/2/3/4/5/6", 200, 24, "1/2/3/4/5/6"],
    ["1/2/3/4/5/6", 200, 23, "1/2/3/4 | 5/6"],
  ] as const) {
    assert.equal(shownAt(line, columns, rows), expected, `${line} at ${columns}x${rows}`)
  }
})

test("SQL and Results are arranged in the order they have", () => {
  for (const [line, arrangement, expected] of [
    ["1/2/3/4 | 5/6", "side-by-side", "1/2/3/4 | 5 | 6"],
    ["1/2/3/4 | 6/5", "side-by-side", "1/2/3/4 | 6 | 5"],
    ["1/2/3/4 | 6 | 5", "stacked", "1/2/3/4 | 6/5"],
    ["(1/2/3/4):40 | 5:9/6", "stacked", "(1/2/3/4):40 | 5:9/6"],
    ["2/5 | 6", "stacked", "2/5/6"],
  ] as const) {
    const layout = arrangeMain(parsePanelLayout(line), arrangement)
    assert.equal(writePanelLayout(layout), expected, `${line} ${arrangement}`)
  }
})
