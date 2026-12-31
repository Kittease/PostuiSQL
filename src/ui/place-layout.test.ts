import assert from "node:assert/strict"
import { test } from "node:test"
import {
  groupPart,
  type PanelLayout,
  type PartSize,
  panelPart,
  parsePanelLayout,
  writePanelLayout,
} from "../core/index.ts"
import { builtInLayout, type LayoutInput, layoutFor } from "./layout.ts"
import { leastOf, numberOf, type PlaceInput, placeLayout } from "./place-layout.ts"
import { mainPanels, sidebarPanels } from "./state.ts"

const cells = (amount: number): PartSize => ({ amount, unit: "cells" })
const percent = (amount: number): PartSize => ({ amount, unit: "percent" })

type Part = number | PanelLayout

/** A panel by its number, which is negative for a hidden one. */
const leaf = (panel: number, size: PartSize | null = null) =>
  panelPart(Math.abs(panel), panel < 0, size)

const group = (kind: "row" | "column", parts: readonly Part[], size: PartSize | null) =>
  groupPart(
    kind,
    parts.map((part) => (typeof part === "number" ? leaf(part) : part)),
    size,
  )
const row = (parts: readonly Part[], size: PartSize | null = null) => group("row", parts, size)
const column = (parts: readonly Part[], size: PartSize | null = null) =>
  group("column", parts, size)

const lists = [1, 2, 3, 4]
const input: PlaceInput = { expanded: "profiles", hidden: [], contentRows: () => 0 }

/** Where each panel is, as `x,y columns x rows`, after its name. */
function place(
  layout: PanelLayout,
  columns: number,
  rows: number,
  changes: Partial<PlaceInput> = {},
): string[] {
  const rect = { x: 0, y: 0, columns, rows }
  return placeLayout(layout, rect, { ...input, ...changes }).map(
    ({ id, rect: { x, y, ...size } }) => `${id} ${x},${y} ${size.columns}x${size.rows}`,
  )
}

test("the built-in layout is 1/2/3/4 | 5/6, and the one of a state without changes", () => {
  assert.deepEqual(builtInLayout, row([column(lists), column([5, 6])]))
  const state: LayoutInput = {
    focus: "sql",
    expanded: "schema",
    zoomed: false,
    contentRows: () => 0,
  }
  assert.deepEqual(layoutFor(state, 60), builtInLayout)
})

test("the line of a layout means the panels of the interface by its numbers", () => {
  assert.deepEqual(parsePanelLayout("1/2/3/4 | 5/6"), builtInLayout)
  assert.equal(writePanelLayout(builtInLayout), "1/2/3/4 | 5/6")
  // The parser knows which numbers are lists, and which ones SQL and Results.
  assert.deepEqual([...sidebarPanels, ...mainPanels].map(numberOf), [1, 2, 3, 4, 5, 6])
  assert.deepEqual([numberOf("sql"), numberOf("results")], [5, 6])
})

test("what the user changed is in the layout of the state", () => {
  const layoutOfState = (changes: Partial<LayoutInput>, columns = 160) =>
    layoutFor(
      { focus: "sql", expanded: "schema", zoomed: false, contentRows: () => 0, ...changes },
      columns,
    )
  const sizes = { sidebarColumns: 40, sqlRows: 12 }
  assert.deepEqual(
    layoutOfState({ sizes }),
    row([column(lists, cells(40)), column([leaf(5, cells(12)), 6])]),
  )
  assert.deepEqual(
    layoutOfState({ sidebarHidden: true }),
    row([column([-1, -2, -3, -4]), column([5, 6])]),
  )
  const main = { arrangement: "side-by-side", resultsFirst: true, sqlColumns: 50 } as const
  assert.deepEqual(
    layoutOfState({ main, sizes }),
    row([column(lists, cells(40)), 6, leaf(5, cells(50))]),
  )
  // Without room for three columns, they are stacked in the same order.
  assert.deepEqual(layoutOfState({ main }, 85), row([column(lists), column([6, 5])]))
  assert.deepEqual(
    layoutOfState({ main, sidebarHidden: true }, 60),
    row([column([-1, -2, -3, -4]), 6, leaf(5, cells(50))]),
  )
})

test("the built-in layout is that of v0.1.0 at every size", () => {
  for (let columns = 60; columns <= 220; columns++) {
    for (let rows = 14; rows <= 78; rows++) {
      const [open, content] = [(columns + rows) % 4, (columns * 7 + rows) % 30]
      const side = columns >= 120 ? 34 : columns >= 96 ? 30 : 26
      let heights = [3, 3, 3, 3].map((least, index) => (index === open ? rows - 9 : least))
      if (rows >= 32) {
        const profiles = Math.min(2 + Math.max(1, content), Math.floor(rows / 4))
        const share = Math.floor((rows - profiles) / 4)
        const schema = Math.floor((rows - profiles) / 2)
        heights = [profiles, schema, share, rows - profiles - schema - share]
      }
      const sql = Math.max(5, Math.min(Math.max(8, 2 + content), Math.floor(rows * 0.4)))
      const expected: string[] = []
      let y = 0
      for (const [index, id] of sidebarPanels.entries()) {
        const height = heights[index] ?? 0
        expected.push(`${id} 0,${y} ${side}x${height}`)
        y += height
      }
      expected.push(`sql ${side},0 ${columns - side}x${sql}`)
      expected.push(`results ${side},${sql} ${columns - side}x${rows - sql}`)
      const expanded = sidebarPanels[open]
      assert.ok(expanded)
      const contentRows = () => content
      assert.deepEqual(place(builtInLayout, columns, rows, { expanded, contentRows }), expected)
    }
  }
})

test("panels go anywhere", () => {
  assert.deepEqual(place(row([5, 6]), 121, 28), ["sql 0,0 60x28", "results 60,0 61x28"])
  assert.deepEqual(place(row([column([2, 5]), 6]), 120, 28), [
    "schema 0,0 60x14",
    "sql 0,14 60x14",
    "results 60,0 60x28",
  ])
  assert.deepEqual(place(column([6, row([column(lists), 5])]), 120, 28), [
    "profiles 0,14 34x5",
    "schema 0,19 34x3",
    "changes 0,22 34x3",
    "queries 0,25 34x3",
    "sql 34,14 86x14",
    "results 0,0 120x14",
  ])
  // Changes has one share, and SQL, which is not next to Results, two.
  assert.deepEqual(place(row([column([3, 5]), 6]), 120, 30), [
    "changes 0,0 60x10",
    "sql 0,10 60x20",
    "results 60,0 60x30",
  ])
})

test("a size is a number of cells or a percentage, as far as the others have their least size", () => {
  const layout = (list: PartSize, sql: PartSize) =>
    row([column(lists, list), column([leaf(5, sql), 6])])
  const sizeOf = (list: PartSize, sql: PartSize) =>
    place(layout(list, sql), 160, 48).filter((panel) => /^(profiles|sql)/.test(panel))
  assert.deepEqual(sizeOf(cells(40), percent(30)), ["profiles 0,0 40x3", "sql 40,0 120x14"])
  assert.deepEqual(sizeOf(percent(25), cells(20)), ["profiles 0,0 40x3", "sql 40,0 120x20"])
  assert.deepEqual(sizeOf(cells(1), cells(1)), ["profiles 0,0 26x3", "sql 26,0 134x5"])
  assert.deepEqual(sizeOf(cells(999), percent(100)), ["profiles 0,0 126x3", "sql 126,0 34x41"])
  // When every part has a size, Results takes what the others leave.
  assert.deepEqual(place(row([leaf(6, cells(40)), leaf(5, cells(50))]), 160, 48), [
    "sql 110,0 50x48",
    "results 0,0 110x48",
  ])
})

test("a hidden panel gives its room to its neighbours", () => {
  assert.deepEqual(place(row([column([-1, -2, -3, -4]), column([5, 6])]), 120, 28), [
    "sql 0,0 120x8",
    "results 0,8 120x20",
  ])
  const apart = row([column([2, leaf(5, cells(9))]), 6])
  assert.deepEqual(place(apart, 120, 28, { hidden: ["sql"] }), [
    "schema 0,0 34x28",
    "results 34,0 86x28",
  ])
})

test("a column with two lists or more opens one of them when its parts have less than 8 rows", () => {
  const layout = row([column([2, 3, 5]), 6])
  assert.deepEqual(place(layout, 120, 24), [
    "schema 0,0 60x9",
    "changes 0,9 60x4",
    "sql 0,13 60x11",
    "results 60,0 60x24",
  ])
  assert.deepEqual(place(layout, 120, 23, { expanded: "changes" }), [
    "schema 0,0 60x3",
    "changes 0,3 60x6",
    "sql 0,9 60x14",
    "results 60,0 60x23",
  ])
  // The list with the focus is in another column: the first one is open.
  assert.deepEqual(place(row([column([3, 4]), 6]), 120, 14), [
    "changes 0,0 34x11",
    "queries 0,11 34x3",
    "results 34,0 86x14",
  ])
})

test("any layout covers its rect once and gives each panel its least size", () => {
  let seed = 7
  const random = (below: number) => {
    seed = (seed * 48_271) % 2_147_483_647
    return seed % below
  }
  const size = () => [null, cells(1 + random(120)), percent(1 + random(100))][random(3)] ?? null
  const build = (panels: readonly number[], kind: "row" | "column"): PanelLayout => {
    const [first = 0] = panels
    if (panels.length === 1) {
      return leaf(random(4) === 0 ? -first : first, size())
    }
    const cut = 1 + random(panels.length - 1)
    const inner = kind === "row" ? "column" : "row"
    return group(
      kind,
      [build(panels.slice(0, cut), inner), build(panels.slice(cut), inner)],
      size(),
    )
  }
  let placings = 0
  for (let round = 0; round < 20_000; round++) {
    const panels = [1, 2, 3, 4, 5, 6]
      .map((panel) => ({ panel, at: random(1000) }))
      .sort((one, other) => one.at - other.at)
      .map(({ panel }) => panel)
    const layout = build(panels, random(2) === 0 ? "row" : "column")
    const rect = { x: 3, y: 2, columns: 60 + random(161), rows: 14 + random(65) }
    const expanded = sidebarPanels[random(4)] ?? "schema"
    const contentRows = () => random(40)
    const placed = placeLayout(layout, rect, { expanded, hidden: [], contentRows })
    if (
      placed.length === 0 ||
      leastOf(layout, "row", []) > rect.columns ||
      leastOf(layout, "column", []) > rect.rows
    ) {
      continue
    }
    placings++
    const name = `${JSON.stringify(layout)} in ${JSON.stringify(rect)}`
    let covered = 0
    for (const [index, { id, rect: own }] of placed.entries()) {
      covered += own.columns * own.rows
      const isResults = id === "results"
      assert.ok(own.columns >= (isResults ? 34 : 26), `${id} of ${name}`)
      assert.ok(own.rows >= (isResults ? 7 : id === "sql" ? 5 : 3), `${id} of ${name}`)
      assert.ok(own.x >= 3 && own.x + own.columns <= 3 + rect.columns, `${id} of ${name}`)
      assert.ok(own.y >= 2 && own.y + own.rows <= 2 + rect.rows, `${id} of ${name}`)
      for (const { rect: other } of placed.slice(index + 1)) {
        const isApart =
          own.x + own.columns <= other.x ||
          other.x + other.columns <= own.x ||
          own.y + own.rows <= other.y ||
          other.y + other.rows <= own.y
        assert.ok(isApart, `${id} of ${name}`)
      }
    }
    assert.equal(covered, rect.columns * rect.rows, name)
  }
  assert.ok(placings > 5_000, `${placings} placings`)
})
