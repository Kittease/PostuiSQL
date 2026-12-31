import assert from "node:assert/strict"
import { test } from "node:test"
import { parsePanelLayout, writePanelLayout } from "./panel-layout.ts"
import { type PanelSide, withHidden, withoutSizes, withPanelBeside } from "./panel-layout-edit.ts"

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
