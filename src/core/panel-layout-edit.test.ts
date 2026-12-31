import assert from "node:assert/strict"
import { test } from "node:test"
import {
  isSameLayout,
  type PanelLayout,
  parsePanelLayout,
  writePanelLayout,
} from "./panel-layout.ts"
import {
  type PanelSide,
  withHidden,
  withNextExchanged,
  withoutSizes,
  withPanelAtEdge,
  withPanelBeside,
  withPanelsExchanged,
  withPartsRotated,
} from "./panel-layout-edit.ts"

/** The three layouts of the design. */
const a = "1/2/3/4 | 5/6"
const b = "2/5 | 6"
const c = "6/(1/2/3/4 | 5)"

test("panels are hidden where they are, and shown again with their size", () => {
  const layout = parsePanelLayout("(1/2:9/3/4):40 | 5/6")
  const hidden = withHidden(layout, [1, 2], true)
  assert.equal(writePanelLayout(hidden), "(-1/-2:9/3/4):40 | 5/6")
  assert.deepEqual(withHidden(hidden, [2, 1], false), layout)
})

test("a layout without sizes keeps its places and what is hidden", () => {
  const layout = parsePanelLayout("6:40%/((1/-2:9/3/4):40 | 5)")
  assert.equal(writePanelLayout(withoutSizes(layout)), "6/(1/-2/3/4 | 5)")
})

test("a panel goes to any side of another one, wherever they are", () => {
  for (const [line, panel, side, target, expected] of [
    [a, 6, "right", 5, "1/2/3/4 | 5 | 6"],
    [a, 6, "left", 5, "1/2/3/4 | 6 | 5"],
    [a, 5, "below", 6, "1/2/3/4 | 6/5"],
    [a, 5, "below", 2, "1/2/5/3/4 | 6"],
    [a, 5, "left", 2, "1/(5 | 2)/3/4 | 6"],
    [b, 5, "above", 6, "2 | 5/6"],
    [b, 5, "left", 2, "5 | 2 | 6"],
    [c, 5, "right", 6, "(6 | 5)/1/2/3/4"],
    [c, 5, "below", 2, "6/1/2/5/3/4"],
    // The one there, itself and one that does not exist.
    [a, 5, "above", 6, a],
    [a, 5, "above", 5, a],
    [a, 5, "above", 7, a],
  ] as const) {
    const layout = withPanelBeside(parsePanelLayout(line), panel, target, side)
    assert.equal(writePanelLayout(layout), expected, `${panel} ${side} ${target} in ${line}`)
  }
})

test("a panel keeps its size in its own row or column only", () => {
  for (const [line, panel, side, target, expected] of [
    ["1/2/3/4 | 5:50 | 6", 6, "left", 5, "1/2/3/4 | 6 | 5:50"],
    ["1/2/3/4 | 5:9/6", 5, "below", 6, "1/2/3/4 | 6/5:9"],
    ["(1/2/3/4):40 | 5:9/6", 6, "right", 5, "(1/2/3/4):40 | 5 | 6"],
    // The two share the room of the other one.
    ["2/3 | 4:50 | 6", 3, "below", 4, "2 | (4/3):50 | 6"],
    // Results takes what the others leave, wherever it goes.
    ["(1/2/3/4):40 | 5:50 | 6", 6, "below", 5, "(1/2/3/4):40 | 5/6"],
  ] as const) {
    const layout = withPanelBeside(parsePanelLayout(line), panel, target, side as PanelSide)
    assert.equal(
      writePanelLayout(layout),
      writePanelLayout(parsePanelLayout(expected)),
      `${panel} ${side} ${target} in ${line}`,
    )
  }
})

/** A move by its keys, as `5 2x`: the panel with the focus, then the count and the key. */
function move(layout: PanelLayout, keys: string, hidden: readonly number[] = []): PanelLayout {
  const [panel = 0, rest = ""] = [Number(keys.slice(0, 1)), keys.slice(2)]
  const [count, key] = [Number(rest.slice(0, -1)), rest.slice(-1)]
  const side = ({ H: "left", J: "below", K: "above", L: "right" } as const)[key]
  if (side !== undefined) {
    return count === 0
      ? withPanelAtEdge(layout, panel, side)
      : withPanelBeside(layout, panel, count, side)
  }
  if (key === "x" && count > 0) {
    return withPanelsExchanged(layout, panel, count)
  }
  const turned =
    key === "x"
      ? withNextExchanged(layout, panel, hidden)
      : withPartsRotated(layout, panel, hidden, (count === 0 ? 1 : count) * (key === "r" ? 1 : -1))
  return turned?.layout ?? layout
}

/** Checks moves, each one from the line before it. */
function assertMoves(moves: readonly (readonly [line: string, keys: string, to: string])[]): void {
  for (const [line, keys, expected] of moves) {
    const moved = writePanelLayout(move(parsePanelLayout(line), keys))
    assert.equal(moved, writePanelLayout(parsePanelLayout(expected)), `${keys} in ${line}`)
  }
}

test("each key gives what the design says on its three layouts", () => {
  for (const [keys, ...expected] of [
    ["5 H", "5 | 1/2/3/4 | 6", "5 | -1/-3/-4 | 2 | 6", "5 | 6/1/2/3/4"],
    ["5 J", "(1/2/3/4 | 6)/5", "(-1/-3/-4 | 2 | 6)/5", "6/1/2/3/4/5"],
    ["5 K", "5/(1/2/3/4 | 6)", "5/(-1/-3/-4 | 2 | 6)", "5/6/1/2/3/4"],
    ["5 L", "1/2/3/4 | 6 | 5", "-1/-3/-4 | 2 | 6 | 5", "6/1/2/3/4 | 5"],
    ["5 6L", "1/2/3/4 | 6 | 5", "-1/-3/-4 | 2 | 6 | 5", "(6 | 5)/1/2/3/4"],
    ["5 2J", "1/2/5/3/4 | 6", "-1/-3/-4 | 2/5 | 6", "6/1/2/5/3/4"],
    ["5 2H", "1/(5 | 2)/3/4 | 6", "-1/-3/-4 | 5 | 2 | 6", "6/1/(5 | 2)/3/4"],
    ["5 x", "1/2/3/4 | 6/5", "-1/-3/-4 | 5/2 | 6", "6/(5 | 1/2/3/4)"],
    ["5 2x", "1/5/3/4 | 2/6", "-1/-3/-4 | 5/2 | 6", "6/(1/5/3/4 | 2)"],
    ["5 r", "1/2/3/4 | 6/5", "-1/-3/-4 | 5/2 | 6", "6/(5 | 1/2/3/4)"],
    ["5 R", "1/2/3/4 | 6/5", "-1/-3/-4 | 5/2 | 6", "6/(5 | 1/2/3/4)"],
  ] as const) {
    assertMoves([a, b, c].map((line, index) => [line, keys, expected[index] ?? ""] as const))
  }
})

test("a rotation goes forward or back, as many times as the count", () => {
  const line = "1/2/3/4 | 5 | 6"
  assertMoves([
    [line, "6 r", "6 | 1/2/3/4 | 5"],
    [line, "6 R", "5 | 6 | 1/2/3/4"],
    [line, "6 2r", "5 | 6 | 1/2/3/4"],
    [line, "6 3r", line],
    [line, "6 7R", "5 | 6 | 1/2/3/4"],
    [line, "2 r", "4/1/2/3 | 5 | 6"],
    [line, "2 999999999R", "4/1/2/3 | 5 | 6"],
  ])
})

test("a panel goes with the next part, or with the one before when it is the last", () => {
  assertMoves([
    [a, "1 x", "2/1/3/4 | 5/6"],
    [a, "3 x", "1/2/4/3 | 5/6"],
    [a, "4 x", "1/2/4/3 | 5/6"],
    ["1/2/3/4 | 5 | 6", "5 x", "1/2/3/4 | 6 | 5"],
    ["6 | 1/2/3/4 | 5", "6 x", "1/2/3/4 | 6 | 5"],
  ])
})

test("hidden parts are passed over, and stay where they are", () => {
  assertMoves([
    ["1/-2/3/4 | 5/6", "1 x", "3/-2/1/4 | 5/6"],
    ["1/-2/3/4 | 5/6", "3 r", "4/-2/1/3 | 5/6"],
    ["1/2/3/-4 | 5/6", "3 x", "1/3/2/-4 | 5/6"],
    // Alone in its column on the screen, it goes with its column.
    ["1/2/3/4 | -5/6", "6 x", "-5/6 | 1/2/3/4"],
    ["1/2/3/4 | -5/6", "6 r", "-5/6 | 1/2/3/4"],
    ["-1/-2/-3/-4 | 5 | 6", "5 x", "-1/-2/-3/-4 | 6 | 5"],
    ["2/(3 | -4) | 5/6/-1", "3 x", "(3 | -4)/2 | 5/6/-1"],
    // Nothing to exchange it with.
    ["5", "5 x", "5"],
    ["5", "5 r", "5"],
  ])
  // As under a report, which hides SQL.
  const layout = move(parsePanelLayout(a), "6 x", [5])
  assert.equal(writePanelLayout(layout), "5/6 | 1/2/3/4")
  assert.equal(withNextExchanged(parsePanelLayout("5 | 6"), 6, [5]), null)
  assert.deepEqual(withNextExchanged(parsePanelLayout("1/-2/3 | 5 | 6"), 5, [])?.exchanged, [6])
  assert.deepEqual(withNextExchanged(parsePanelLayout("5 | 1/-2/3"), 5, [])?.exchanged, [1, 3])
})

test("a panel that moves keeps its size in its own row or column only", () => {
  assertMoves([
    ["(1/2/3/4):40 | 5:50 | 6", "5 H", "5:50 | (1/2/3/4):40 | 6"],
    ["(1/2/3/4):40 | 5:50 | 6", "5 x", "(1/2/3/4):40 | 6 | 5:50"],
    ["(1/2/3/4):40 | 5:50 | 6", "5 r", "6 | (1/2/3/4):40 | 5:50"],
    ["(1/2/3/4):40 | 5:50 | 6", "5 6x", "(1/2/3/4):40 | 6 | 5:50"],
    ["(1/2/3/4):40 | 5:50 | 6", "5 K", "5/((1/2/3/4):40 | 6)"],
    ["(1/2/3/4):40 | 5:9/6", "5 L", "(1/2/3/4):40 | 6 | 5"],
    ["(1/2:9/3/4):40 | 5:12/6", "5 2x", "(1/5/3/4):40 | 2/6"],
    ["5:50/(6 | 1/2/3/4)", "6 J", "5:50/1/2/3/4/6"],
  ])
})

test("whatever the keys, each panel is there once and the line reads back the same", () => {
  // Always the same sequence: a failure can be run again.
  let seed = 11
  const next = (below: number) => {
    seed = (seed * 48271) % 2147483647
    return seed % below
  }
  let layout = parsePanelLayout("(1/2:9/-3/4):40 | 5:30%/6")
  for (let step = 0; step < 5000; step++) {
    const count = next(3) === 0 ? "" : String(1 + next(6))
    const keys = `${1 + next(6)} ${count}${"HJKLxrR".charAt(next(7))}`
    const moved = move(layout, keys, next(4) === 0 ? [5] : [])
    const line = writePanelLayout(moved)
    const context = `step ${step}: ${keys} in ${writePanelLayout(layout)} gives ${line}`
    assert.ok(isSameLayout(parsePanelLayout(line), moved), context)
    layout = next(5) === 0 ? withHidden(moved, [1 + next(5)], next(2) === 0) : moved
  }
})
