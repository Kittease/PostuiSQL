import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { column, layoutA, layoutB, layoutC, row } from "../../test/helpers/layouts.ts"
import type { PanelLayout } from "../core/index.ts"
import { cyclePanel, type Direction, focusPanel, movePanel } from "./actions.ts"
import { builtInLayout } from "./layout.ts"
import { panelIds } from "./panel-ids.ts"
import { numberOf, placeLayout } from "./place-layout.ts"
import { type AppState, createState, type PanelId } from "./state.ts"
import { panelBeside } from "./walk-layout.ts"

function idOf(panel: number): PanelId {
  const id = panelIds[panel - 1]
  assert.ok(id, `panel ${panel}`)
  return id
}

/** The state of an app whose panels had the focus in that order. */
function stateAfter(...panels: readonly number[]): AppState {
  const state = createState()
  for (const panel of panels) {
    focusPanel(state, idOf(panel))
  }
  return state
}

/**
 * Presses keys, separated by spaces, and gives the panel with the focus after each: `h`, `j`, `k`
 * and `l` with a count or not, `t` for Tab and `T` for Shift+Tab.
 */
function walk(state: AppState, layout: PanelLayout, keys: string): string {
  const visited = keys.split(" ").map((typed) => {
    const key = typed.slice(-1)
    const count = Number(typed.slice(0, -1) || "1")
    if (key === "t" || key === "T") {
      cyclePanel(state, layout, key === "t" ? count : -count)
    } else {
      movePanel(state, layout, key as Direction, count)
    }
    return numberOf(state.focus)
  })
  return visited.join(" ")
}

describe("on 1/2/3/4 | 5/6", () => {
  test("the layout is the built-in one", () => assert.deepEqual(layoutA, builtInLayout))

  test("the first moves go to Results, and back to Profiles", () => {
    assert.equal(walk(createState(), layoutA, "l h h k"), "6 1 1 1")
  })

  test("a move between the columns goes back to the panel that had the focus last", () => {
    assert.equal(walk(stateAfter(1), layoutA, "j j l k k h l j h"), "2 3 6 5 5 3 5 6 3")
  })

  test("a count stops at the last panel", () => {
    assert.equal(walk(stateAfter(1), layoutA, "2j 9j 2k 9k 9l 999999999k 9h"), "3 4 2 1 6 5 1")
  })
})

describe("on 2/5 | 6, with the other lists hidden", () => {
  test("no move reaches a hidden panel", () => {
    assert.equal(walk(stateAfter(2), layoutB, "h k j j l l j k"), "2 2 5 5 6 6 6 6")
  })

  test("a move to the left goes to the one of the two that had the focus last", () => {
    assert.equal(walk(stateAfter(2, 5), layoutB, "l h k l h"), "6 5 2 6 2")
  })

  test("Tab goes along the numbers of the panels shown", () => {
    assert.equal(walk(stateAfter(2), layoutB, "t t t T T 2t"), "5 6 2 6 5 2")
  })
})

describe("on 6/(1/2/3/4 | 5)", () => {
  test("Results is above all the others", () => {
    assert.equal(walk(stateAfter(3, 6), layoutC, "h l k j k"), "6 6 6 1 6")
    assert.equal(walk(stateAfter(2), layoutC, "k k k"), "1 6 6")
    assert.equal(walk(stateAfter(5), layoutC, "k j j"), "6 5 5")
  })

  test("a move down goes to the part that had the focus last, by its nearest panel", () => {
    assert.equal(walk(stateAfter(3, 5, 6), layoutC, "j h k 2k j l"), "5 3 2 6 1 5")
  })

  test("a count goes on through the lists", () => {
    assert.equal(walk(stateAfter(1, 6), layoutC, "3j 9k"), "3 6")
  })

  test("Tab follows the numbers, not the places", () => {
    assert.equal(walk(stateAfter(1), layoutC, "t t t t t t T"), "2 3 4 5 6 1 6")
  })
})

test("a move enters a row or a column along the way by its nearest panel", () => {
  const layout = row(column(row(1, 2), 3), 5, column(4, 6))
  // 1 had the focus last on the left, but 2 is before it.
  assert.equal(walk(stateAfter(3, 1, 5), layout, "h h l l"), "2 1 2 5")
  // The part that had it last is chosen first.
  assert.equal(walk(stateAfter(1, 3, 5), layout, "h k h j"), "3 1 1 3")
})

test("a report takes the place of Results, and no move reaches SQL", () => {
  for (const [layout, start, keys, visited] of [
    [layoutA, 1, "l k j t T h", "6 6 6 1 6 1"],
    [layoutB, 2, "l h k j", "6 2 2 2"],
    [layoutC, 1, "l k j t", "1 6 1 2"],
  ] as const) {
    const state = stateAfter(start)
    // Only whether there is one counts here.
    state.report.opened = {} as NonNullable<AppState["report"]["opened"]>
    assert.equal(walk(state, layout, keys), visited, JSON.stringify(layout))
  }
})

test("in any layout, a move goes to a panel that touches the first one, when there is any", () => {
  let seed = 11
  const random = (below: number) => {
    seed = (seed * 48_271) % 2_147_483_647
    return seed % below
  }
  const shuffled = <T>(items: readonly T[]) =>
    items
      .map((item) => ({ item, at: random(1000) }))
      .sort((one, other) => one.at - other.at)
      .map(({ item }) => item)
  const build = (panels: readonly number[], isRow: boolean): PanelLayout => {
    const parts: (number | PanelLayout)[] = []
    for (let at = 0; at < panels.length; ) {
      const most = Math.min(panels.length - at, panels.length - 1)
      const length = 1 + random(most)
      const [first = 0, ...others] = panels.slice(at, at + length)
      parts.push(
        others.length === 0
          ? random(4) === 0
            ? -first
            : first
          : build([first, ...others], !isRow),
      )
      at += length
    }
    return isRow ? row(...parts) : column(...parts)
  }
  const rect = { x: 0, y: 0, columns: 400, rows: 200 }
  let moves = 0
  for (let round = 0; round < 3000; round++) {
    const layout = build(shuffled([1, 2, 3, 4, 5, 6]), random(2) === 0)
    const recent = shuffled(panelIds)
    const placed = placeLayout(layout, rect, {
      expanded: "schema",
      hidden: [],
      contentRows: () => 0,
    })
    for (const { id, rect: from } of placed) {
      for (const direction of ["h", "j", "k", "l"] as const) {
        const name = `${direction} from ${id} in ${JSON.stringify(layout)}`
        const next = panelBeside(layout, id, direction, { hidden: [], recent })
        const to = placed.find((other) => other.id === next)?.rect
        const [right, bottom] = [from.x + from.columns, from.y + from.rows]
        const isAtEdge = { h: from.x === 0, k: from.y === 0, l: right === 400, j: bottom === 200 }
        assert.equal(to === undefined, isAtEdge[direction], name)
        if (to !== undefined) {
          moves++
          const touches = {
            h: to.x + to.columns === from.x,
            k: to.y + to.rows === from.y,
            l: to.x === right,
            j: to.y === bottom,
          }
          assert.ok(touches[direction], `${name}, to ${next}`)
        }
      }
    }
  }
  assert.ok(moves > 10_000, `${moves} moves`)
})
