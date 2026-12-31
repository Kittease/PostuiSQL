import assert from "node:assert/strict"
import { test } from "node:test"
import { type LayoutInput, layoutOf, minimumSize } from "./layout.ts"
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
        const sizes = { sidebarColumns: wanted, sqlRows: wanted }
        for (const { id, rect } of place(columns, rows, { sizes }).panels) {
          const least = id === "sql" ? 5 : id === "results" ? 7 : 3
          assert.ok(rect.rows >= least && rect.columns >= 26, `${id} at ${columns}x${rows}`)
        }
      }
    }
  }
})

test("SQL and Results side by side cover the main pane with their least widths, at every size", () => {
  for (let columns = minimumSize.columns; columns <= 200; columns += 7) {
    for (const sidebarHidden of [false, true]) {
      for (const resultsFirst of [false, true]) {
        for (const wanted of [null, 1, 60, 999]) {
          const main = { arrangement: "side-by-side", resultsFirst, sqlColumns: wanted } as const
          const sizes = { sidebarColumns: wanted, sqlRows: null }
          const { panels } = place(columns, 30, { main, sidebarHidden, sizes })
          const sql = panels.find(({ id }) => id === "sql")?.rect
          const results = panels.find(({ id }) => id === "results")?.rect
          assert.ok(sql && results)
          const name = `${JSON.stringify(main)} at ${columns}`
          assert.equal(columns, Math.max(sql.x + sql.columns, results.x + results.columns), name)
          if (columns - (sidebarHidden ? 0 : 26) < 60) {
            assert.equal(sql.x, results.x, name)
            assert.equal(sql.rows + results.rows, 28, name)
          } else {
            const [left, right] = resultsFirst ? [results, sql] : [sql, results]
            assert.deepEqual([left.y, right.y, left.rows, right.rows], [0, 0, 28, 28], name)
            assert.equal(left.x + left.columns, right.x, name)
            assert.ok(sql.columns >= 26 && results.columns >= 34, name)
          }
        }
      }
    }
  }
})
