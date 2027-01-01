import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { typeSampleKinds, typeSampleRows } from "../../../test/fixtures/type-samples.ts"
import { timeLimit } from "../../../test/helpers/speed.ts"
import { openUiTest, shownTheme, type UiTest } from "../../../test/helpers/ui.ts"
import type { Value, ValueKind } from "../../core/index.ts"
import { focusPanel, toggleZoom } from "../actions.ts"
import { darkTheme } from "../theme.ts"
import { cellRenderer, cellWidth, fitCell } from "./cells.ts"
import { columnOf, type GridColumn, maxColumnWidth } from "./columns.ts"
import { Grid } from "./grid.ts"
import { SyntheticSource } from "./testing.ts"

// Update the snapshots with: node --test --test-update-snapshots src/ui/grid/cells.test.ts
const asText = { serializers: [(value: string) => value] }

const noKeys = { primary: false, foreign: false }
const foreign = { primary: false, foreign: true }
const draw = cellRenderer("NULL")

/** What a value of this kind looks like. */
function look(value: Value, kind: ValueKind = "text", keys = noKeys) {
  return draw(value, columnOf("a", kind, keys), darkTheme)
}

/** The text of a cell, tail included. */
function shown(value: Value, kind: ValueKind = "text", keys = noKeys): string {
  const { text, tail } = look(value, kind, keys)
  return text + tail
}

/** The app with these rows in the grid, which has the focus. */
async function openRows(
  columns: readonly GridColumn[],
  rows: readonly (readonly Value[])[],
  size: { columns?: number; rows?: number } = {},
): Promise<UiTest> {
  const ui = openUiTest(size)
  const source = new SyntheticSource(
    rows.length,
    columns.length,
    (row, column) => rows[row]?.[column] ?? null,
  )
  const grid = new Grid({ source, columns, windowSize: 200, run: ui.app.run })
  ui.update((state) => {
    state.grid = grid
    focusPanel(state, "results")
  })
  await ui.settle()
  return ui
}

describe("the samples of every type of the seed", () => {
  const columns = typeSampleKinds.map(([name, kind]) =>
    columnOf(name, kind, { primary: name === "id", foreign: false }),
  )

  test("in one grid", async (t) => {
    const ui = await openRows(columns, typeSampleRows, { columns: 620, rows: 16 })
    ui.update(toggleZoom)
    t.assert.snapshot(ui.screen(), asText)
  })

  for (const [width, height] of [
    [80, 24],
    [160, 50],
  ] as const) {
    test(`at ${width}x${height}`, async (t) => {
      const ui = await openRows(columns, typeSampleRows, { columns: width, rows: height })
      t.assert.snapshot(ui.screen(), asText)
      ui.press("$")
      t.assert.snapshot(ui.screen(), asText)
    })
  }
})

describe("each kind of value", () => {
  test("NULL, empty text and the word NULL are different", () => {
    assert.deepEqual(look(null), { text: "NULL", tail: "", color: darkTheme.muted, italic: true })
    assert.deepEqual(look(""), { text: "''", tail: "", color: darkTheme.muted, italic: false })
    assert.deepEqual(look("NULL"), {
      text: "NULL",
      tail: "",
      color: darkTheme.text,
      italic: false,
    })
  })

  test("NULL is written as the settings say, on one line", () => {
    const column = columnOf("a", "number", foreign)
    assert.equal(cellRenderer("∅")(null, column, darkTheme).text, "∅")
    assert.equal(cellRenderer("a\nb")(null, column, darkTheme).text, "a\\nb")
  })

  test("a boolean has a sign and a word", () => {
    assert.equal(shown("t", "boolean"), "✓ true")
    assert.equal(shown("f", "boolean"), "✗ false")
    assert.equal(look("t", "boolean").color, darkTheme.success)
    assert.equal(look("f", "boolean").color, darkTheme.muted)
    assert.equal(shown("maybe", "boolean"), "maybe")
    assert.equal(shown("t"), "t")
  })

  test("numbers keep every digit", () => {
    for (const number of ["9223372036854775807", "1234.5600", "NaN", "-Infinity", "1e-45"]) {
      assert.equal(shown(number, "number"), number)
    }
  })

  test("enums, JSON and arrays have a colour", () => {
    assert.equal(look("paid", "enum").color, darkTheme.syntax.keyword)
    assert.equal(look("{}", "json").color, darkTheme.syntax.function)
    assert.equal(look("{1,2}", "array").color, darkTheme.syntax.function)
    assert.equal(shown('{NULL,"a b"}', "array"), '{NULL,"a b"}')
  })

  test("JSON loses the spaces between its parts, and only those", () => {
    for (const [json, compact] of [
      ['{"b": 1,  "a": [true, null]}', '{"b":1,"a":[true,null]}'],
      ['{\n  "a b": "c  d"\n}', '{"a b":"c  d"}'],
      ['{"a \\" b": "\\\\", "c": 1}', '{"a \\" b":"\\\\","c":1}'],
      ['" a "', '" a "'],
      ["9007199254740993", "9007199254740993"],
    ] as const) {
      assert.equal(shown(json, "json"), compact)
    }
    assert.match(shown(`[${" ".repeat(5000)}1]`, "json"), /^\[…$/)
  })

  test("bytea shows its first bytes and its size", () => {
    for (const [bytes, expected] of [
      [0, "\\x 0 B"],
      [2, "\\xabab 2 B"],
      [8, `\\x${"ab".repeat(8)} 8 B`],
      [9, `\\x${"ab".repeat(8)}… 9 B`],
      [1023, `\\x${"ab".repeat(8)}… 1023 B`],
      [1024, `\\x${"ab".repeat(8)}… 1 kB`],
      [1600, `\\x${"ab".repeat(8)}… 1.5 kB`],
      [1024 * 1024 - 1, `\\x${"ab".repeat(8)}… 1023 kB`],
      [3 * 1024 * 1024, `\\x${"ab".repeat(8)}… 3 MB`],
    ] as const) {
      const text = shown(`\\x${"ab".repeat(bytes)}`, "bytea")
      assert.equal(text, expected)
      assert.ok(text.length <= maxColumnWidth)
    }
    assert.equal(shown("abc\\000", "bytea"), "abc\\000")
  })

  test("the time zone of a timestamp stays in view when the microseconds are cut", () => {
    for (const [value, tail] of [
      ["2026-02-28 13:45:30.123456+00", "+00"],
      ["2026-02-28 13:45:30-03:30", "-03:30"],
      ["1890-01-01 00:00:00+00:09:21", "+00:09:21"],
      ["0044-03-15 12:00:00+00 BC", "+00 BC"],
      ["2026-02-28 13:45:30.123456", ""],
      ["-infinity", ""],
    ] as const) {
      const cell = look(value, "timestamp")
      assert.equal(cell.tail, tail, value)
      assert.equal(cell.text + cell.tail, value)
    }
    const { text, tail } = fitCell(look("2026-02-28 13:45:30.123456+00", "timestamp"), 28)
    assert.equal(text + tail, "2026-02-28 13:45:30.1234…+00")
  })

  test("a value that points to a row has a marker, which NULL has not", () => {
    assert.equal(shown("17", "number", foreign), "17 →")
    assert.equal(shown(null, "number", foreign), "NULL")
    assert.equal(shown("17", "number", { primary: true, foreign: true }), "17 →")
    const { text, tail } = fitCell(look("a long reference", "text", foreign), 8)
    assert.equal(text + tail, "a lon… →")
  })

  test("control characters are escapes", () => {
    assert.equal(shown("a\nb\tc\x1b[31m\u202e"), "a\\nb\\tc\\x1b[31m\\u202e")
    assert.equal(shown('{"line\nbreak"}', "array"), '{"line\\nbreak"}')
    assert.equal(shown("a\nb", "enum"), "a\\nb")
    assert.equal(shown("a\nb", "unknown"), "a\\nb")
  })

  test("text that is not read to its end has a mark, even when it takes little room", () => {
    const marks = `e${"\u0301".repeat(500)}`
    assert.ok(shown(marks).endsWith("…"))
    assert.equal(cellWidth(look(marks)), 2)
    // The cut never leaves half a character.
    assert.ok(shown(`${"a".repeat(199)}🎉${"b".repeat(50)}`).endsWith("a…"))
  })

  test("a cell never takes more than its width", () => {
    const values: [string, ValueKind][] = [
      ["日本語の文字", "text"],
      ["👩‍👩‍👧👩‍👩‍👧👩‍👩‍👧", "text"],
      ["2026-02-28 13:45:30+00", "timestamp"],
      ["\\xdeadbeef", "bytea"],
      ["", "text"],
    ]
    for (const [value, kind] of values) {
      for (let width = 1; width <= maxColumnWidth; width++) {
        const cell = fitCell(look(value, kind, foreign), width)
        assert.ok(cellWidth(cell) <= width, `${value} in ${width}`)
      }
    }
  })
})

test("a cell of 1 MB takes as long to draw as a short one", () => {
  const megabyte = 1024 * 1024
  /** The fastest of several runs: the others were slowed down by something else. */
  const time = (value: string, kind: ValueKind): number => {
    let best = Number.POSITIVE_INFINITY
    for (let run = 0; run < 20; run++) {
      const start = performance.now()
      for (let count = 0; count < 200; count++) {
        fitCell(look(value, kind), maxColumnWidth)
      }
      best = Math.min(best, performance.now() - start)
    }
    return best
  }
  for (const [kind, piece] of [
    ["text", "long\n"],
    ["json", '["a", 1], '],
    ["json", "          "],
    ["array", "a,"],
    ["bytea", "\\x00"],
    ["timestamp", "2026:"],
    ["unknown", "日本"],
  ] as const) {
    // Both are longer than what is read, and one is 256 times longer than the other.
    const short = time(piece.repeat(4096 / piece.length), kind)
    const long = time(piece.repeat(megabyte / piece.length), kind)
    assert.ok(long < 20 * short + timeLimit(1), `${kind}: ${long} ms instead of ${short} ms`)
  }
})

describe("on the screen", () => {
  test("NULL and empty text can be told apart without colour", async () => {
    const ui = await openRows([columnOf("a", "text", noKeys)], [[null], [""], ["x"]])
    assert.match(ui.screen(), /◻ NULL /)
    assert.match(ui.screen(), /◻ '' /)
  })

  test("wide, combining and control characters keep the columns aligned", async () => {
    const texts = [
      "plain",
      "日本語",
      "日本語".repeat(20),
      "e\u0301te\u0301",
      "\u0301first",
      `e${"\u0301".repeat(500)}`,
      "👩‍👩‍👧 🇫🇷 🎉",
      "👩‍👩‍👧".repeat(50),
      "العربية",
      "a\r\n\tb\x1b[2J\x07",
      "\u202eabc\u2028",
      "\ud83d",
      "x".repeat(1_000_000),
      null,
      "",
    ]
    for (const kind of ["text", "number"] as const) {
      for (const keys of [noKeys, foreign]) {
        const columns = [columnOf("a", kind, keys), columnOf("b", "text", noKeys)]
        const rows = texts.map((text, index) => [text, `<${index}>`])
        const ui = await openRows(columns, rows, { columns: 100, rows: 40 })
        const places = texts.map((_, index) => ui.terminal.find(`<${index}>`)?.x)
        assert.ok(places[0] !== undefined)
        assert.deepEqual(new Set(places), new Set([places[0]]), kind)
        // On the right, the last column of each cell is the end of its text.
        if (kind === "number") {
          for (const [index, text] of texts.entries()) {
            const at = ui.terminal.find(`<${index}>`)
            const last = ui.terminal.cell((at?.x ?? 0) - 3, at?.y ?? 0).text
            const end = text !== null && keys.foreign ? "→" : { 0: "n", 12: "…", 13: "L" }[index]
            assert.ok(end === undefined || last === end, `${index}: ${last}`)
          }
        }
      }
    }
  })

  test("the marker is muted, and bright under the cursor", async () => {
    const columns = [columnOf("customer_id", "number", foreign)]
    const ui = await openRows(columns, [["17"], ["18"], [null]])
    for (const [text, color, marker] of [
      ["17 →", shownTheme.onCursor, shownTheme.onCursor],
      ["18 →", shownTheme.text, shownTheme.muted],
    ] as const) {
      const at = ui.terminal.find(text)
      assert.ok(at, text)
      assert.equal(ui.terminal.cell(at.x, at.y).fg, color, text)
      assert.equal(ui.terminal.cell(at.x + 3, at.y).fg, marker, text)
    }
  })
})
