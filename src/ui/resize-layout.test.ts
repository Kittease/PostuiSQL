import assert from "node:assert/strict"
import { describe, test } from "node:test"
import type { Rect } from "tui"
import { openUiTest } from "../../test/helpers/ui.ts"
import { createFakeServices } from "../core/fakes/index.ts"
import {
  groupPart,
  type PanelLayout,
  panelPart,
  parsePanelLayout,
  writePanelLayout,
} from "../core/index.ts"
import { focusPanel } from "./actions.ts"
import { panelIds } from "./panel-ids.ts"
import { chosenLayout } from "./panel-sizes/arrangement.ts"
import { panelSizesPath } from "./panel-sizes/panel-sizes.ts"
import { leastOf, type PlaceInput, placeLayout, placeParts, shownIn } from "./place-layout.ts"
import { type Resize, resizeLayout } from "./resize-layout.ts"
import { sidebarPanels } from "./state.ts"

const input: PlaceInput = { expanded: "schema", hidden: [], contentRows: () => 0 }

/** The place of the panels on a screen of 160x50. */
const work: Rect = { x: 0, y: 0, columns: 160, rows: 48 }

/** The line of a layout after a change, or why there is no border to move. */
function resized(
  line: string,
  change: Resize,
  rect: Rect = work,
  hidden: PlaceInput["hidden"] = [],
) {
  const { expanded, contentRows } = input
  const result = resizeLayout(
    parsePanelLayout(line),
    rect,
    { expanded, hidden, contentRows },
    change,
  )
  return result.border === "found" ? writePanelLayout(result.layout) : result.border
}

/** The layouts A, B and C of the design. */
const a = "1/2/3/4 | 5/6"
const b = "2/5 | 6"
const c = "6/(1/2/3/4 | 5)"

test("the borders of three layouts move as they were designed", () => {
  for (const [line, panel, along, by, expected] of [
    [a, "sql", "column", 10, "1/2/3/4 | 5:18/6"],
    [a, "sql", "row", 10, "(1/2/3/4):26 | 5/6"],
    [a, "results", "column", -10, "1/2/3/4 | 5:18/6"],
    [a, "schema", "row", 10, "(1/2/3/4):44 | 5/6"],
    [a, "schema", "column", 3, "1:3/2/3:8/4:12 | 5/6"],
    [b, "sql", "column", 10, "2:14/5 | 6"],
    [b, "sql", "row", 10, "(2/5):90 | 6"],
    [b, "schema", "column", 10, "2:34/5 | 6"],
    [b, "results", "row", 10, "(2/5):70 | 6"],
    [b, "results", "column", 10, "none"],
    [c, "sql", "column", 10, "6/(1/2/3/4 | 5):34"],
    [c, "sql", "row", 10, "6/((1/2/3/4):26 | 5)"],
    [c, "results", "column", 10, "6/(1/2/3/4 | 5):14"],
    [c, "results", "row", 10, "none"],
    // 24 rows for the four lists.
    [c, "changes", "column", 10, "folded"],
    [c, "changes", "row", 10, "6/((1/2/3/4):44 | 5)"],
  ] as const) {
    assert.equal(
      resized(line, { panel, along, by }),
      expected,
      `${panel} ${along} ${by} in ${line}`,
    )
  }
})

test("a border stops where a panel would be too small, and then changes nothing", () => {
  for (const [line, panel, along, by, expected] of [
    [a, "sql", "column", 999, "1/2/3/4 | 5:41/6"],
    [a, "sql", "column", -999, "1/2/3/4 | 5:5/6"],
    [a, "profiles", "row", 999, "(1/2/3/4):126 | 5/6"],
    ["1/2/3/4 | 5:60/6", "sql", "column", 5, "1/2/3/4 | 5:60/6"],
    ["1/2/3/4 | 5:60/6", "sql", "column", -1, "1/2/3/4 | 5:40/6"],
    ["1/2/3/4 | 5:50%/6", "sql", "column", 0, "1/2/3/4 | 5:50%/6"],
    ["1/2/3/4 | 5:50%/6", "sql", "column", 1, "1/2/3/4 | 5:25/6"],
    [b, "schema", "column", 999, "2:43/5 | 6"],
    [c, "results", "column", 999, "6/(1/2/3/4 | 5):12"],
    [c, "results", "column", -999, "6/(1/2/3/4 | 5):41"],
  ] as const) {
    assert.equal(
      resized(line, { panel, along, by }),
      expected,
      `${panel} ${along} ${by} in ${line}`,
    )
  }
})

test("what is hidden has no border", () => {
  const change = { panel: "results", along: "column", by: 3 } as const
  assert.equal(resized(a, change, work, ["sql"]), "none")
  assert.equal(resized("2/-5/6", change), "2:21/6")
  assert.equal(resized("5/6", { panel: "sql", along: "row", by: 3 }), "none")
})

test("any border moves alone in any layout, until a side has its least size", () => {
  let seed = 11
  const random = (below: number) => {
    seed = (seed * 48_271) % 2_147_483_647
    return seed % below
  }
  const build = (panels: readonly number[], kind: "row" | "column"): PanelLayout => {
    const [first = 0] = panels
    const size = random(3) === 0 ? ({ amount: 1 + random(90), unit: "cells" } as const) : null
    if (panels.length === 1) {
      return panelPart(first, random(5) === 0, size)
    }
    const count = Math.min(panels.length, 2 + random(3))
    const parts: PanelLayout[] = []
    for (let index = 0; index < count; index++) {
      const from = Math.floor((panels.length * index) / count)
      const to = Math.floor((panels.length * (index + 1)) / count)
      parts.push(build(panels.slice(from, to), kind === "row" ? "column" : "row"))
    }
    return groupPart(kind, parts, size)
  }
  /** The lengths of the parts of the row or column whose border moves for a panel. */
  const lengthsAround = (
    layout: PanelLayout,
    rect: Rect,
    place: PlaceInput,
    { panel, along }: Resize,
  ): { own: number; lengths: number[]; least: number[] } | null => {
    const { parts } = placeParts(layout, rect, place)
    const own = parts.findIndex(({ index }) => {
      const part = layout.parts[index]
      return part !== undefined && shownIn(part, []).includes(panel)
    })
    const placed = parts[own]
    const part = placed === undefined ? undefined : layout.parts[placed.index]
    if (placed === undefined || part === undefined) {
      return null
    }
    const inside = lengthsAround(part, placed.rect, place, { panel, along, by: 0 })
    if (inside !== null || layout.kind !== along || parts.length < 2) {
      return inside
    }
    return {
      own,
      lengths: parts.map((one) => (along === "row" ? one.rect.columns : one.rect.rows)),
      least: parts.map((one) => one.least),
    }
  }
  let moves = 0
  for (let round = 0; round < 20_000; round++) {
    const panels = [1, 2, 3, 4, 5, 6]
      .map((panel) => ({ panel, at: random(1000) }))
      .sort((one, other) => one.at - other.at)
      .map(({ panel }) => panel)
    const layout = groupPart("row", build(panels, "row").parts, null)
    const rect = { x: 0, y: 0, columns: 60 + random(161), rows: 14 + random(65) }
    const place: PlaceInput = {
      expanded: sidebarPanels[random(4)] ?? "schema",
      hidden: [],
      contentRows: () => 4,
    }
    const panel = panelIds[random(6)] ?? "sql"
    const change: Resize = {
      panel,
      along: random(2) === 0 ? "row" : "column",
      by: random(61) - 30,
    }
    const fits =
      leastOf(layout, "row", []) <= rect.columns && leastOf(layout, "column", []) <= rect.rows
    const before = lengthsAround(layout, rect, place, change)
    if (!fits || !shownIn(layout, []).includes(panel)) {
      continue
    }
    const { border, layout: next } = resizeLayout(layout, rect, place, change)
    const name = `${JSON.stringify(change)} in ${writePanelLayout(layout)} at ${rect.columns}x${rect.rows}`
    if (border !== "found") {
      assert.equal(before === null, border === "none", name)
      assert.deepEqual(next, layout, name)
      continue
    }
    assert.ok(before, name)
    const after = lengthsAround(next, rect, place, change)
    assert.ok(after, name)
    const { own, lengths, least } = before
    const other = own === lengths.length - 1 ? own - 1 : own + 1
    const moved = (after.lengths[own] ?? 0) - (lengths[own] ?? 0)
    assert.deepEqual(
      after.lengths,
      lengths.map((length, index) =>
        index === own ? length + moved : index === other ? length - moved : length,
      ),
      name,
    )
    if (moved !== change.by) {
      const short = change.by > 0 ? other : own
      assert.equal(after.lengths[short], least[short], name)
    }
    // The panels still cover the rect, each with its least size: `placeLayout` has its own test.
    assert.equal(
      placeLayout(next, rect, place).reduce(
        (sum, one) => sum + one.rect.columns * one.rect.rows,
        0,
      ),
      rect.columns * rect.rows,
      name,
    )
    moves += moved === 0 ? 0 : 1
  }
  assert.ok(moves > 3_000, `${moves} moves`)
})

describe("the keys move the borders of three layouts, with a count on either side of Ctrl+w", () => {
  for (const [line, panel, key, expected] of [
    [a, "sql", "+", "1/2/3/4 | 5:18/6"],
    [a, "results", "-", "1/2/3/4 | 5:18/6"],
    [a, "changes", "<", "(1/2/3/4):26 | 5/6"],
    [b, "sql", "+", "2:14/5 | 6"],
    [b, "schema", ">", "(2/5):90 | 6"],
    [b, "results", "+", "(2/5):70 | 6"],
    [c, "sql", "+", "6/(1/2/3/4 | 5):34"],
    [c, "results", "+", "6/(1/2/3/4 | 5):14"],
    [c, "changes", "+", "6/((1/2/3/4):44 | 5)"],
  ] as const) {
    test(`10 ${key} in ${panel} of ${line}`, async () => {
      for (const keys of [
        ["1", "0", "ctrl+w", key],
        ["ctrl+w", "1", "0", key],
      ]) {
        const services = createFakeServices()
        services.files.contents.set(panelSizesPath(services), JSON.stringify({ layout: line }))
        const ui = openUiTest({ columns: 160, rows: 50, services })
        await ui.settle()
        ui.update((state) => focusPanel(state, panel))
        ui.press(...keys)
        assert.equal(writePanelLayout(chosenLayout(ui.app.state)), expected, keys.join(" "))
      }
    })
  }
})
