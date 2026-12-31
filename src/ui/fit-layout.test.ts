import assert from "node:assert/strict"
import { test } from "node:test"
import { groupPart, type PanelLayout, panelPart, parsePanelLayout } from "../core/index.ts"
import { panelsWithoutRoom } from "./fit-layout.ts"
import {
  builtInLayout,
  type LayoutInput,
  layoutOf,
  minimumSize,
  mostMessageRows,
} from "./layout.ts"
import { panelIds } from "./panel-ids.ts"
import { leastOf, numberOf, shownIn } from "./place-layout.ts"
import { type PanelId, sidebarPanels } from "./state.ts"

const idsOf = (numbers: string): PanelId[] =>
  [...numbers].map((number) => panelIds[Number(number) - 1] ?? "sql")
const numbersOf = (ids: readonly PanelId[]) => ids.map(numberOf).sort().join("")

test("the panels that had the focus the longest ago leave a room that is too small", () => {
  for (const [line, columns, rows, recent, shown] of [
    ["1/2/3/4 | 5 | 6", 86, 22, "561234", "123456"],
    ["1/2/3/4 | 5 | 6", 85, 22, "561234", "56"],
    ["1/2/3/4 | 5 | 6", 85, 22, "265134", "12346"],
    ["1/2/3/4 | 5 | 6", 85, 22, "256134", "12345"],
    ["1/2/3/4/5/6", 60, 24, "123456", "123456"],
    ["1/2/3/4/5/6", 60, 23, "123456", "12345"],
    ["1/2/3/4/5/6", 60, 23, "654321", "23456"],
    // One that is too high leaves, and a lower one that had the focus before it can stay.
    ["1/2/3/4/5/6", 60, 14, "265134", "126"],
    ["1 | 2 | 3 | 4 | 5 | 6", 80, 22, "612345", "16"],
    ["1 | 2 | 3 | 4 | 5 | 6", 80, 22, "123456", "123"],
    // Only the panel in the way leaves, and not the whole column around it.
    ["2/(5 | 6) | 1", 80, 22, "162534", "126"],
    // A hidden panel needs no room, and does not come back.
    ["1/2/3/4 | -5 | 6", 60, 22, "652134", "12346"],
  ] as const) {
    const layout = parsePanelLayout(line)
    const out = panelsWithoutRoom(layout, { x: 0, y: 0, columns, rows }, [], idsOf(recent))
    const left = shownIn(layout, []).filter((id) => !out.includes(id))
    assert.equal(numbersOf(left), shown, `${line} at ${columns}x${rows} after ${recent}`)
  }
})

test("a panel that is not among the recent ones is the first to leave", () => {
  const room = { x: 0, y: 0, columns: 80, rows: 22 }
  const out = panelsWithoutRoom(parsePanelLayout("1/2/3/4 | 5 | 6"), room, [], ["results"])
  assert.deepEqual(out, ["sql"])
})

const input: LayoutInput = {
  focus: "profiles",
  expanded: "profiles",
  zoomed: false,
  contentRows: () => 90,
}

test("nothing ever leaves the built-in layout, whatever has the focus and with a long message", () => {
  for (let columns = minimumSize.columns; columns <= 200; columns++) {
    for (let rows = minimumSize.rows; rows <= 70; rows++) {
      for (const focus of panelIds) {
        const messageRows = mostMessageRows(rows)
        const screen = { x: 0, y: 0, columns, rows }
        const layout = layoutOf(screen, { ...input, focus, messageRows })
        assert.equal(layout?.panels.length, 6, `${focus} at ${columns}x${rows}`)
      }
    }
  }
  assert.equal(shownIn(builtInLayout, []).length, 6)
})

let seed = 11
function random(below: number): number {
  seed = (seed * 48_271) % 2_147_483_647
  return seed % below
}

function shuffled<T>(values: readonly T[]): T[] {
  return values
    .map((value) => ({ value, at: random(1000) }))
    .sort((one, other) => one.at - other.at)
    .map(({ value }) => value)
}

function build(panels: readonly number[], kind: "row" | "column"): PanelLayout {
  const size = random(2) === 0 ? null : ({ amount: 1 + random(100), unit: "cells" } as const)
  const [first = 1] = panels
  if (panels.length === 1) {
    return panelPart(first, random(5) === 0, size)
  }
  const cut = 1 + random(panels.length - 1)
  const inner = kind === "row" ? "column" : "row"
  return groupPart(
    kind,
    [build(panels.slice(0, cut), inner), build(panels.slice(cut), inner)],
    size,
  )
}

test("any layout covers the screen once, with the focus on it and the least size of each panel", () => {
  let short = 0
  for (const [columns, rows] of [
    [60, 16],
    [80, 24],
    [120, 30],
    [160, 50],
  ] as const) {
    for (let round = 0; round < 4_000; round++) {
      const layout = build(shuffled([1, 2, 3, 4, 5, 6]), random(2) === 0 ? "row" : "column")
      const hidden: PanelId[] = random(4) === 0 ? ["sql"] : []
      const shown = shownIn(layout, hidden)
      const recent = shuffled(panelIds)
      const focus = recent.find((id) => shown.includes(id))
      if (focus === undefined) {
        continue
      }
      const messageRows = random(2) === 0 ? 0 : mostMessageRows(rows)
      const expanded = sidebarPanels[random(4)] ?? "schema"
      const screen = { x: 0, y: 0, columns, rows }
      const place = (order: readonly PanelId[]) =>
        layoutOf(screen, {
          ...{ focus: order[0] ?? focus, recent: order, expanded, zoomed: false },
          ...{ hidden, layout, messageRows, contentRows: () => round % 40 },
        })?.panels ?? []
      const placed = place(recent)
      const name = `${JSON.stringify(layout)} at ${columns}x${rows}, ${messageRows}, ${recent}`
      const ids = placed.map(({ id }) => id)
      assert.ok(ids.includes(focus), name)

      const height = rows - 2 - messageRows
      const covered = new Set<number>()
      let cells = 0
      for (const { id, rect } of placed) {
        assert.ok(rect.columns >= (id === "results" ? 34 : 26), `${id} of ${name}`)
        assert.ok(rect.rows >= (id === "results" ? 7 : id === "sql" ? 5 : 3), `${id} of ${name}`)
        cells += rect.columns * rect.rows
        for (let y = rect.y; y < rect.y + rect.rows; y++) {
          for (let x = rect.x; x < rect.x + rect.columns; x++) {
            assert.ok(x < columns && y < height, `${id} of ${name}`)
            covered.add(y * columns + x)
          }
        }
      }
      assert.deepEqual([cells, covered.size], [columns * height, columns * height], name)

      // No panel is out that there is room for, and going between those on the screen changes nothing.
      const out = shown.filter((id) => !ids.includes(id))
      short += out.length > 0 ? 1 : 0
      for (const id of out) {
        const others = [...hidden, ...out.filter((one) => one !== id)]
        const fits =
          leastOf(layout, "row", others) <= columns && leastOf(layout, "column", others) <= height
        assert.ok(!fits, `${id} is out of ${name}`)
        assert.ok(place([id, ...recent.filter((one) => one !== id)]).some((one) => one.id === id))
      }
      const next = ids[random(ids.length)] ?? focus
      const order = [next, ...recent.filter((id) => id !== next)]
      assert.deepEqual(place(order), placed, name)
    }
  }
  assert.ok(short > 2_000, `${short} layouts without room`)
})
