import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { openUiTest, type UiTest } from "../../../test/helpers/ui.ts"
import type { Value } from "../../core/index.ts"
import type { ValueKind } from "../../pg/types/index.ts"
import { focusPanel, notify, setTheme } from "../actions.ts"
import { confirm } from "../components/dialog.ts"
import { columnOf } from "../grid/columns.ts"
import { Grid } from "../grid/grid.ts"
import { SyntheticSource } from "../grid/testing.ts"
import { darkTheme } from "../theme.ts"

// Update the snapshots with: node --test --test-update-snapshots src/ui/detail/detail.test.ts
const asText = { serializers: [(value: string) => value] }

const sizes = [
  [80, 24],
  [160, 50],
] as const

const nested = JSON.stringify({
  order: {
    id: 1042,
    paid: true,
    coupon: null,
    empty: {},
    items: Array.from({ length: 12 }, (_, index) => ({ sku: `USB-${index}`, tags: ["漢字", "b"] })),
    note: "Leave the parcel with the neighbour on the second floor, never in front of the door, and ring twice before leaving.",
  },
})

/** The app with one cell for each value, and the focus on the first. */
async function openValues(
  cells: readonly (readonly [kind: ValueKind, value: Value])[],
  { columns, rows }: { columns?: number; rows?: number } = {},
): Promise<UiTest> {
  const ui = openUiTest({ columns, rows })
  const source = new SyntheticSource(1, cells.length, (_, column) => cells[column]?.[1] ?? null)
  const grid = new Grid({
    source,
    columns: cells.map(([kind], index) =>
      columnOf(`${kind}_${index}`, kind, { primary: false, foreign: false }),
    ),
    windowSize: 200,
    run: ui.app.run,
  })
  ui.update((state) => {
    state.grid = grid
    focusPanel(state, "results")
  })
  await ui.settle()
  return ui
}

/** The lines inside the box, without its border and the spaces at their end. */
function inside(ui: UiTest): string[] {
  const lines = ui.terminal.screen()
  const top = lines.findIndex((line) => line.includes(`─ ${ui.app.state.detail?.title} ─`))
  assert.ok(top >= 0, "The value is not open")
  const left = lines[top]?.indexOf(`╭─ ${ui.app.state.detail?.title} ─`) ?? 0
  const shown: string[] = []
  for (const line of lines.slice(top + 1)) {
    if (line.charAt(left) !== "│") {
      break
    }
    shown.push(line.slice(left + 2, line.indexOf("│", left + 1)).trimEnd())
  }
  return shown
}

for (const [columns, rows] of sizes) {
  describe(`at ${columns}x${rows}`, () => {
    test("a nested JSON value is indented and scrolls", async (t) => {
      const ui = await openValues([["json", nested]], { columns, rows })
      const before = ui.screen()
      ui.press("K")
      t.assert.snapshot(ui.screen(), asText)
      const start = inside(ui)
      assert.deepEqual(start.slice(0, 4), [
        "{",
        '  "order": {',
        '    "id": 1042,',
        '    "paid": true,',
      ])

      ui.press("3", "j")
      assert.deepEqual(inside(ui).slice(0, -3), start.slice(3))
      ui.press("k")
      assert.deepEqual(inside(ui).slice(0, -2), start.slice(2))
      ui.press("G")
      t.assert.snapshot(ui.screen(), asText)
      assert.equal(inside(ui).at(-1), "}")
      ui.press("g", "g")
      assert.deepEqual(inside(ui), start)
      ui.press("escape")
      assert.equal(ui.screen(), before)
    })

    test("a text is wrapped, with its line ends", async (t) => {
      const text = `Dear all,\r\n\n\t${"these are 漢字 words ".repeat(9)}\nBye\x1b.`
      const ui = await openValues([["text", text]], { columns, rows })
      ui.press("K")
      t.assert.snapshot(ui.screen(), asText)
    })

    test("binary data is a hex dump", async (t) => {
      const ui = await openValues([["bytea", `\\x${"00ff48656c6c6f0a".repeat(100)}`]], {
        columns,
        rows,
      })
      ui.press("K", "2", "j")
      t.assert.snapshot(ui.screen(), asText)
      assert.match(inside(ui).at(0) ?? "", /^0020 {2}00 ff 48 65 .* {2}\.\.Hello\.\.\.Hello\.$/)
    })
  })
}

test("each key scrolls as in vim, and stops at both ends", async () => {
  const text = Array.from({ length: 100 }, (_, index) => `line ${index}`).join("\n")
  const ui = await openValues([["text", text]])
  ui.press("K")
  const page = inside(ui).length
  assert.equal(page, 20)
  for (const [keys, first] of [
    ["j", 1],
    ["down", 2],
    ["k", 1],
    ["5 up", 0],
    ["ctrl+d", 10],
    ["ctrl+f", 30],
    ["2 ctrl+f", 70],
    ["pagedown", 80],
    ["j", 80],
    ["k", 79],
    ["ctrl+u", 69],
    ["ctrl+b", 49],
    ["pageup", 29],
    ["1 5 G", 14],
    ["G", 80],
    ["4 0 g g", 39],
    ["9 9 9 9 9 9 9 j", 80],
    ["g g", 0],
    ["end", 80],
    ["home", 0],
  ] as const) {
    ui.press(...keys.split(" "))
    assert.equal(inside(ui).at(0), `line ${first}`, keys)
    assert.ok(ui.screen().includes(` ${first + 1}-${first + page} of 100 `), keys)
  }
})

test("the same part stays in view when the terminal is resized", async () => {
  const text = Array.from({ length: 80 }, (_, index) => `<${index}> ${"word ".repeat(30)}`).join(
    "\n",
  )
  const ui = await openValues([["text", text]])
  ui.press("K")
  while (!inside(ui).at(0)?.startsWith("<40>")) {
    ui.press("j")
  }
  for (const [columns, rows] of [
    [160, 50],
    [60, 16],
    [40, 10],
    [80, 24],
  ] as const) {
    ui.terminal.resize(columns, rows)
    if (columns >= 60) {
      assert.match(inside(ui).at(0) ?? "", /^<40>/, `${columns}x${rows}`)
    }
  }
})

test("a value of 1 MB is only read as far as it is shown", async () => {
  // Counted by the rows laid out, because a time would depend on the machine.
  const size = 1_000_000
  const item = '{"sku": "USB-漢字", "qty": 2},'
  for (const [kind, value, last] of [
    ["json", `[${item.repeat(size / item.length)}1]`, "]"],
    ["json", `"${"x".repeat(size)}"`, 'x"'],
    ["text", `${"lorem ipsum ".repeat(size / 12)}end`, "end"],
    ["text", `${"x".repeat(size)}!`, "x!"],
    ["text", `${"a\n".repeat(size / 2)}end`, "end"],
    ["bytea", `\\x${"00ff".repeat(size / 2)}`, ".."],
  ] as const) {
    const ui = await openValues([[kind, value]])
    ui.press("K")
    const { detail } = ui.app.state
    assert.ok(detail)
    assert.equal(inside(ui).length, 20)
    if (kind !== "bytea") {
      assert.match(ui.screen(), / 1-20, more below /)
      ui.press("ctrl+d")
      assert.equal(detail.show(74, 20).count, null)
      assert.ok(detail.laidOut <= 31, `${detail.laidOut} rows were laid out`)
    }
    ui.press("G")
    assert.ok(inside(ui).at(-1)?.endsWith(last), inside(ui).at(-1))
    assert.match(ui.screen(), / \d+-(\d+) of \1 /)
  }
})

describe("copying", () => {
  const compact = '{"a":[1,  2],"b":"漢\\n"}'
  for (const [name, kind, value] of [
    ["JSON", "json", compact],
    ["text", "text", "one\r\n\ttwo\x1b "],
    ["binary data", "bytea", "\\x00ff"],
    ["a boolean", "boolean", "t"],
    ["an empty text", "text", ""],
    ["a long text, scrolled", "text", "word ".repeat(1000)],
  ] as const) {
    test(`${name} gives the raw value`, async () => {
      const ui = await openValues([[kind, value]])
      ui.services.clipboard.text = "before"
      ui.press("K", "j", "y")
      await ui.settle()
      assert.equal(ui.services.clipboard.text, value)
      assert.match(ui.screen(), /Copied the whole value\./)
      assert.ok(ui.app.state.detail, "The value stays open")
    })
  }

  test("NULL copies nothing, and says so", async () => {
    const ui = await openValues([["text", null]])
    ui.services.clipboard.text = "before"
    ui.press("K", "y")
    await ui.settle()
    assert.equal(ui.services.clipboard.text, "before")
    assert.match(ui.screen(), /NULL has no text to copy\./)
  })

  test("a clipboard that fails is reported", async () => {
    const ui = await openValues([["text", "a"]], { columns: 160, rows: 50 })
    ui.services.clipboard.failNext(new Error("xclip is missing."))
    ui.press("K", "y")
    await ui.settle()
    assert.match(ui.screen(), /The value was not copied\. The system clipboard failed: xclip/)
  })
})

test("values that would look like nothing are described", async () => {
  const ui = await openValues([
    ["text", null],
    ["text", ""],
    ["bytea", "\\x"],
    ["boolean", "f"],
  ])
  for (const expected of [
    "This value is NULL.",
    "This value is an empty text.",
    "This value has no bytes.",
    "false",
  ]) {
    ui.press("K")
    assert.deepEqual(inside(ui), [expected])
    ui.press("q", "l")
  }
})

test("JSON has the colours of the theme", async () => {
  const ui = await openValues([["json", '{"key":"text","n":12,"w":true}']])
  ui.press("K")
  const { syntax, muted, overlay } = darkTheme
  for (const [text, color] of [
    ['"key"', syntax.parameter],
    ['"text"', syntax.string],
    ["12", syntax.number],
    ["true", syntax.keyword],
    ["{", muted],
  ] as const) {
    const at = ui.terminal.find(text)
    assert.ok(at, text)
    const { fg, bg } = ui.terminal.cell(at.x, at.y)
    assert.deepEqual([fg, bg], [color, overlay], text)
  }
  for (const name of ["light", "terminal"] as const) {
    const before = ui.screen()
    ui.update((state) => setTheme(state, name))
    assert.equal(ui.screen(), before)
  }
})

test("the panels behind get no key", async () => {
  const ui = await openValues([
    ["text", "a"],
    ["text", "b"],
  ])
  ui.press("K", "l", "tab", "[", ":", "?", "g", "1")
  const { state } = ui.app
  assert.deepEqual(
    [state.focus, state.tab, state.help, state.grid?.column],
    ["results", "results", null, 0],
  )
  ui.press("K")
  assert.equal(state.detail, null)
  ui.press("l", "K")
  assert.deepEqual(inside(ui), ["b"])
  assert.equal(ui.stops(), 0)
})

test("a dialog goes over the value, which takes the keys again after it", async () => {
  const ui = await openValues([["text", "a\n".repeat(50)]])
  ui.press("K", "j")
  const before = ui.screen()
  ui.app.run(async () => {
    await confirm(ui.app, { title: "Sure?", message: "Go on?" })
  })
  ui.press("j", "escape")
  await ui.settle()
  assert.equal(ui.screen(), before)
  ui.press("k")
  assert.match(ui.screen(), / 1-20 of 51 /)
})

test("an error is shown and Ctrl+c is kept for what is running", async () => {
  const ui = await openValues([["text", "a"]])
  ui.press("K")
  ui.update((state) => notify(state, "It failed.", "error"))
  assert.match(ui.screen(), /It failed\./)
  ui.press("ctrl+c")
  assert.ok(ui.app.state.detail, "Ctrl+c only cancels what is running")
  assert.equal(ui.stops(), 0)
})

test("K without a value says why", async () => {
  const ui = openUiTest()
  ui.press("g", "6", "K")
  assert.equal(ui.app.state.detail, null)

  const open = (source: SyntheticSource) => {
    const columns = [columnOf("a", "text", { primary: false, foreign: false })]
    ui.update((state) => {
      state.grid = new Grid({ source, columns, windowSize: 200, run: ui.app.run })
    })
  }
  open(new SyntheticSource(0, 1))
  await ui.settle()
  ui.press("K")
  assert.equal(ui.app.state.detail, null)
  assert.match(ui.screen(), /the result has no rows/)

  const slow = new SyntheticSource(1, 1)
  slow.pause()
  open(slow)
  ui.press("K")
  assert.equal(ui.app.state.detail, null)
  ui.advance(5000)
  ui.advance(0)
  assert.match(ui.screen(), /This row is not loaded yet/)
  slow.resume()
  await ui.settle()
  ui.press("K")
  assert.deepEqual(inside(ui), ["r0c0"])
})
