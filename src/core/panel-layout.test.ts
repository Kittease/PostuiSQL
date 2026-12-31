import assert from "node:assert/strict"
import { test } from "node:test"
import {
  groupPart,
  type PanelLayout,
  PanelLayoutError,
  type PartSize,
  panelPart,
  parsePanelLayout,
  writePanelLayout,
} from "./panel-layout.ts"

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

/** A generator of whole numbers below a limit, the same at each run. */
function randomNumbers(seed: number): (limit: number) => number {
  let state = seed
  return (limit) => {
    state = (state * 48271) % 2147483647
    return state % limit
  }
}

function mistakeOf(line: string): PanelLayoutError {
  try {
    parsePanelLayout(line)
  } catch (error) {
    assert.ok(error instanceof PanelLayoutError, `${line}: ${error}`)
    return error
  }
  assert.fail(`${line} was read`)
}

test("the lines of the specification are read, and written back as they are", () => {
  const lines: [string, PanelLayout][] = [
    ["1/2/3/4 | 5/6", row([column([1, 2, 3, 4]), column([5, 6])])],
    ["5 | 6", row([column([-1, -2, -3, -4]), 5, 6])],
    ["2/5 | 6", row([column([-1, -3, -4]), column([2, 5]), 6])],
    ["6/(1/2/3/4 | 5)", column([6, row([column([1, 2, 3, 4]), 5])])],
    [
      "(1/2/3/4):40 | 5:30%/6",
      row([column([1, 2, 3, 4], cells(40)), column([leaf(5, percent(30)), 6])]),
    ],
    ["2/-3/5 | 6", row([column([-1, -4]), column([2, -3, 5]), 6])],
    ["(2/5):70 | 6", row([column([-1, -3, -4]), column([2, 5], cells(70)), 6])],
  ]
  for (const [line, layout] of lines) {
    assert.deepEqual(parsePanelLayout(line), layout, line)
    assert.equal(writePanelLayout(layout), line)
  }
})

test("a panel that is left out is hidden where the specification puts it", () => {
  const lines: [string, PanelLayout][] = [
    // The missing lists are in a column on the far left, in the order of their numbers.
    ["4/2 | 5/6", row([column([-1, -3]), column([4, 2]), column([5, 6])])],
    ["6/(2 | 5)", row([column([-1, -3, -4]), column([6, row([2, 5])])])],
    // One alone needs no column.
    ["1/2/4 | 5/6", row([-3, column([1, 2, 4]), column([5, 6])])],
    // SQL is above Results, and Results below SQL.
    ["1/2/3/4 | 6", row([column([1, 2, 3, 4]), column([-5, 6])])],
    ["1/2/3/4 | 5", row([column([1, 2, 3, 4]), column([5, -6])])],
    ["1/6/2/3/4", column([1, -5, 6, 2, 3, 4])],
    ["1/5/2/3/4", column([1, 5, -6, 2, 3, 4])],
    // The two share the width that one had in a row, and in a column each has its own height.
    ["1/2/3/4 | 6:50", row([column([1, 2, 3, 4]), column([-5, 6], cells(50))])],
    ["1/2/3/4/6:9", column([1, 2, 3, 4, -5, leaf(6, cells(9))])],
    // Without both, they are on the far right.
    ["1/2/3/4", row([column([1, 2, 3, 4]), column([-5, -6])])],
    ["3 | 1", row([column([-2, -4]), 3, 1, column([-5, -6])])],
    ["2", row([column([-1, -3, -4]), 2, column([-5, -6])])],
    ["6", row([column([-1, -2, -3, -4]), column([-5, 6])])],
  ]
  for (const [line, layout] of lines) {
    assert.deepEqual(parsePanelLayout(line), layout, line)
    assert.equal(writePanelLayout(layout), line)
  }
})

test("the same layout can be written in several ways", () => {
  const lines: [string, string][] = [
    ["1/2/3/4|5/6", "1/2/3/4 | 5/6"],
    ["  ( 1 / 2/3/4 ) : 40 |\t5 : 30 % / - 6 ", "(1/2/3/4):40 | 5:30%/-6"],
    // Option and Space make a no-break space on a Mac, right after the keys of a `|`.
    ["5\u00a0|\u00a06", "5 | 6"],
    ["((5)) | (6)", "5 | 6"],
    ["(5:40) | 6", "5:40 | 6"],
    ["((2/5):40) | 6", "(2/5):40 | 6"],
    ["2 | (5 | 6)", "2 | 5 | 6"],
    ["(2/5)/6", "2/5/6"],
    ["(1/2/3/4) | (5/6)", "1/2/3/4 | 5/6"],
    ["5:007 | 6", "5:7 | 6"],
    // What is hidden is written only when its place would be lost without it.
    ["-1/-2/-3/-4 | 5 | 6", "5 | 6"],
    ["1/2/3/4 | -5/6", "1/2/3/4 | 6"],
    ["1/2/3/4 | 6/-5", "1/2/3/4 | 6/-5"],
    ["-2/-1/-3/-4 | 5 | 6", "-2/-1/-3/-4 | 5 | 6"],
    ["-1/-3/-4 | -2/5 | 6", "-2/5 | 6"],
    ["(-1/-2/-3/-4):40 | 5/6", "(-1/-2/-3/-4):40 | 5/6"],
    ["1/2/3/4 | -5:9/6", "1/2/3/4 | -5:9/6"],
    ["1/2/3/4 | 5 | -6:80", "1/2/3/4 | 5 | -6:80"],
    // A size of the whole layout is refused, so this list is not left out.
    ["-1 | (2/3/4/5/6):40", "-1 | (2/3/4/5/6):40"],
  ]
  for (const [line, written] of lines) {
    const layout = parsePanelLayout(line)
    assert.equal(writePanelLayout(layout), written, line)
    assert.deepEqual(parsePanelLayout(written), layout, line)
  }
})

test("a mistake says where it is and what to do", () => {
  const deep = (depth: number) => `${"(".repeat(depth)}5${")".repeat(depth)} | 6`
  const mistakes: [string, number, string][] = [
    ["", 1, "The layout is empty. Write the number of at least one panel, such as 5 | 6."],
    ["  ", 1, "The layout is empty. Write the number of at least one panel, such as 5 | 6."],
    ["5 | 6/5", 7, "Panel 5 is written twice, at characters 1 and 7. Keep only one."],
    ["5 | -5", 6, "Panel 5 is written twice, at characters 1 and 6. Keep only one."],
    ["5 | 7", 5, "There is no panel 7, at character 5. The panels are 1 to 6."],
    ["0", 1, "There is no panel 0, at character 1. The panels are 1 to 6."],
    ["56", 1, "There is no panel 56, at character 1. The panels are 1 to 6."],
    ["05", 1, "There is no panel 05, at character 1. The panels are 1 to 6."],
    [
      "6/(1/2 | 5",
      3,
      "The parenthesis opened at character 3 is never closed. Add ) at the end of its group.",
    ],
    [
      "1/2) | 5",
      4,
      "The parenthesis closed at character 4 was never opened. Remove it, or add ( before its group.",
    ],
    ...["5:0 | 6", "5:0% | 6", "5:101% | 6", "5:10000 | 6", `5:${"9".repeat(400)} | 6`].map(
      (line): [string, number, string] => [
        line,
        3,
        "The size at character 3 must be from 1 to 9999 columns or rows, or from 1% to 100%.",
      ],
    ),
    ...["5: | 6", "5:-3 | 6", "5:"].map((line): [string, number, string] => [
      line,
      2,
      "A size is missing after the : at character 2. Write a number of columns or rows, or a percentage such as 30%.",
    ]),
    [
      "(5:30):20 | 6",
      8,
      "The size at character 8 is the second one of the same part. Keep only one.",
    ],
    [
      "5:30:20 | 6",
      6,
      "The size at character 6 is the second one of the same part. Keep only one.",
    ],
    [
      "2 | (5 | 6):40",
      13,
      "The size at character 13 is that of a row inside a row, which are one row. Give a size to its parts instead.",
    ],
    [
      "(2/5):40%/6",
      7,
      "The size at character 7 is that of a column inside a column, which are one column. Give a size to its parts instead.",
    ],
    ...[
      ["(5 | 6):40", 9],
      ["5:40", 3],
    ].map(([line, at]): [string, number, string] => [
      String(line),
      Number(at),
      `The size at character ${at} is that of the whole layout, which always fills the screen. Remove it.`,
    ]),
    [
      "-5 | -6",
      1,
      "Every panel of the layout is hidden. Remove the - before at least one of them.",
    ],
    ...(
      [
        ["5 |", 4],
        ["5 | | 6", 5],
        ["/5", 1],
        ["()", 2],
        ["(", 2],
        [":40", 1],
      ] as const
    ).map(([line, at]): [string, number, string] => [
      line,
      at,
      `A panel is missing at character ${at}. Write its number, or a group in parentheses.`,
    ]),
    ...["-", "--5", "-(1/2) | 5"].map((line): [string, number, string] => [
      line,
      1,
      "The - at character 1 must be followed by the number of a panel. To hide several panels, write - before each one.",
    ]),
    ...(
      [
        ["5 6", 3],
        ["5(6)", 2],
        ["5-6", 2],
        ["(1 2) | 5", 4],
      ] as const
    ).map(([line, at]): [string, number, string] => [
      line,
      at,
      `Nothing says where the part at character ${at} goes. Write | before it to put it beside the one before, or / to put it below.`,
    ]),
    ...(
      [
        ["sql | 6", 1, '"s"'],
        ["5 , 6", 3, '","'],
        ["5 | 🐘", 5, '"🐘"'],
        ["5:3.5 | 6", 4, '"."'],
        ["5 \u001b[31m", 3, '"\\u001b"'],
        ["5 %", 3, '"%"'],
      ] as const
    ).map(([line, at, character]): [string, number, string] => [
      line,
      at,
      `${character} at character ${at} means nothing in a layout. Write numbers of panels with | / ( ) - : and % only.`,
    ]),
    ...[deep(11), "(".repeat(100_000)].map((line): [string, number, string] => [
      line,
      11,
      "Too many parentheses are inside one another at character 11. Remove those that are not needed.",
    ]),
  ]
  for (const [line, position, message] of mistakes) {
    const error = mistakeOf(line)
    assert.deepEqual([error.message, error.position], [message, position], line.slice(0, 20))
  }
  assert.equal(writePanelLayout(parsePanelLayout(deep(10))), "5 | 6")
})

test("every layout that is written is read back as the same one", () => {
  const random = randomNumbers(208)
  const size = () =>
    [null, null, cells(1 + random(9999)), percent(1 + random(100))][random(4)] ?? null

  /** A row or a column of these panels, or the panel alone. */
  function layoutOf(
    panels: readonly Part[],
    kind: "row" | "column",
    isWhole: boolean,
  ): PanelLayout {
    const only = panels.length === 1 ? panels[0] : undefined
    if (typeof only === "number") {
      return leaf(only, isWhole ? null : size())
    }
    const count = 2 + random(panels.length - 1)
    const shares: Part[][] = Array.from({ length: count }, () => [])
    for (const [index, panel] of panels.entries()) {
      shares[index < count ? index : random(count)]?.push(panel)
    }
    const other = kind === "row" ? "column" : "row"
    return group(
      kind,
      shares.map((share) => layoutOf(share, other, false)),
      isWhole ? null : size(),
    )
  }

  let shorter = 0
  for (let round = 0; round < 20_000; round++) {
    const panels = [1, 2, 3, 4, 5, 6]
    for (let index = panels.length - 1; index > 0; index--) {
      const other = random(index + 1)
      const [one = 0, two = 0] = [panels[index], panels[other]]
      panels[index] = two
      panels[other] = one
    }
    const shown = random(6)
    const signed = panels.map((panel, index) =>
      index !== shown && random(2) === 0 ? -panel : panel,
    )
    const layout = layoutOf(signed, random(2) === 0 ? "row" : "column", true)
    const line = writePanelLayout(layout)
    assert.deepEqual(parsePanelLayout(line), layout, line)
    shorter += line.replace(/:\d+/g, "").replace(/[^1-6]/g, "").length < 6 ? 1 : 0
  }
  assert.ok(shorter > 100, `${shorter} lines leave panels out`)
})

test("any text is either a layout, or a mistake at a place in it", () => {
  const random = randomNumbers(805)
  const pieces = [
    "1",
    "2",
    "3",
    "5",
    "6",
    "5",
    "6",
    "|",
    "/",
    "|",
    "/",
    "(",
    ")",
    ":9",
    ":30%",
    "-",
  ]
  let read = 0
  for (let round = 0; round < 50_000; round++) {
    const line = Array.from({ length: 1 + random(9) }, () => pieces[random(pieces.length)]).join("")
    try {
      const layout = parsePanelLayout(line)
      const written = writePanelLayout(layout)
      assert.deepEqual(parsePanelLayout(written), layout, line)
      assert.equal(writePanelLayout(parsePanelLayout(written)), written, line)
      read++
    } catch (error) {
      assert.ok(error instanceof PanelLayoutError, `${line}: ${error}`)
      assert.ok(error.position >= 1 && error.position <= line.length + 1, line)
    }
  }
  assert.ok(read > 1000, `${read} layouts`)
})
