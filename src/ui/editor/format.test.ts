import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { openUiTest, type UiTest } from "../../../test/helpers/ui.ts"
import { formatSql } from "../../engines/postgresql/sql.ts"
import { focusPanel, openObject } from "../actions.ts"
import type { Position } from "./buffer.ts"
import { at } from "./testing.ts"

/** The app on the SQL panel, which holds `sql`. */
function openEditor(sql: string, cursor: Position = at(0, 0), columns = 80, rows = 24): UiTest {
  const ui = openUiTest({ columns, rows })
  ui.update((state) => {
    openObject(state, { kind: "query", title: "scratch" }, sql)
    focusPanel(state, "sql")
    state.editor.vim.moveTo(cursor)
  })
  return ui
}

const buffer = (ui: UiTest) => ui.app.state.editor.vim.buffer

/** Checks that the whole edit is one step of the history. */
function assertOneStep(ui: UiTest, before: string): void {
  const after = buffer(ui).text
  ui.press("u")
  assert.equal(buffer(ui).text, before)
  assert.equal(buffer(ui).undo(), false)
  ui.press("ctrl+r")
  assert.equal(buffer(ui).text, after)
}

const unformatted = [
  "select id,status from public.orders",
  "   where total>100 and status='paid' -- paid only",
  "order by id desc;",
].join("\n")

const formatted = [
  "SELECT id, status",
  "FROM public.orders",
  "WHERE total > 100",
  "  AND status = 'paid' -- paid only",
  "ORDER BY id DESC;",
].join("\n")

/** Three statements, with a comment between the first two. */
const script = [
  "select 1,2;",
  "-- the   orders",
  "select a",
  "from t where x=1",
  "  and y=2;",
  "",
  "select 3,4;",
].join("\n")

const second = ["SELECT a", "FROM t", "WHERE x = 1", "  AND y = 2;"]

for (const [columns, rows] of [
  [80, 24],
  [160, 50],
] as const) {
  describe(`at ${columns}x${rows}`, () => {
    test("gg=G formats the whole text, as one undo step", () => {
      const ui = openEditor(unformatted, at(1, 5), columns, rows)
      ui.press("g", "g", "=", "G")
      assert.equal(buffer(ui).text, formatted)
      assert.equal(buffer(ui).text, formatSql(unformatted))
      assert.deepEqual(buffer(ui).cursor, at(0, 0))
      assert.match(ui.screen(), /1 {3}SELECT id, status/)
      assert.match(ui.screen(), /3 {3}AND status = 'paid' -- paid only/)
      assert.match(ui.screen(), /5 SQL · scratch \[\+\]/)
      assertOneStep(ui, unformatted)
    })
  })
}

describe("==", () => {
  const lines = script.split("\n")
  const others = { before: lines.slice(0, 2), after: lines.slice(5) }
  const secondOnly = [...others.before, ...second, ...others.after].join("\n")

  for (const line of [2, 3, 4]) {
    test(`on line ${line + 1} formats its statement, and nothing around it`, () => {
      const ui = openEditor(script, at(line, 3))
      ui.press("=", "=")
      assert.equal(buffer(ui).text, secondOnly)
      assert.deepEqual(buffer(ui).cursor, at(2, 0))
      assertOneStep(ui, script)
    })
  }

  test("with a count formats the statements of those lines", () => {
    const ui = openEditor(script, at(4, 0))
    ui.press("3", "=", "=")
    const text = [...others.before, ...second, "", "SELECT 3, 4;"].join("\n")
    assert.equal(buffer(ui).text, text)
    assert.deepEqual(buffer(ui).cursor, at(2, 0))
    assertOneStep(ui, script)
  })

  test("includes a semicolon on a line of its own", () => {
    const ui = openEditor("select 1,2\n;\nselect 3,4")
    ui.press("=", "=")
    assert.equal(buffer(ui).text, "SELECT 1, 2;\nselect 3,4")
  })

  test("formats a statement without a semicolon, up to its last word", () => {
    const ui = openEditor("select 1;\nselect a\nfrom t\n\n-- the   end", at(2, 0))
    ui.press("=", "=")
    assert.equal(buffer(ui).text, "select 1;\nSELECT a\nFROM t\n\n-- the   end")
    assert.deepEqual(buffer(ui).cursor, at(1, 0))
  })

  test("works from an empty line inside the statement", () => {
    const ui = openEditor("select 1,2;\nselect a\n\nfrom t;\nselect 3,4;", at(2, 0))
    ui.press("=", "=")
    assert.equal(buffer(ui).text, "select 1,2;\nSELECT a\nFROM t;\nselect 3,4;")
    assert.deepEqual(buffer(ui).cursor, at(1, 0))
  })

  test("formats every statement that is on the line", () => {
    const ui = openEditor("select\n1; select 2,3\n; select 4,5\n;\nselect 6,7", at(1, 0))
    ui.press("=", "=")
    assert.equal(buffer(ui).text, "SELECT 1;\nSELECT 2, 3;\nSELECT 4, 5\n;\nselect 6,7")
  })

  for (const [line, name] of [
    [1, "a comment"],
    [5, "an empty line"],
  ] as const) {
    test(`changes nothing on ${name} between two statements`, () => {
      const ui = openEditor(script, at(line, 0))
      ui.press("=", "=")
      assert.equal(buffer(ui).text, script)
      assert.deepEqual(buffer(ui).cursor, at(line, 0))
      assert.equal(buffer(ui).undo(), false)
    })
  }
})

describe("a range of lines", () => {
  const cases: [keys: string[], cursor: Position, text: string[], to: Position][] = [
    [["=", "j"], at(2, 0), ["SELECT a", "FROM t", "WHERE x = 1", "  and y=2;"], at(2, 0)],
    [["V", "="], at(4, 4), ["select a", "from t where x=1", "  AND y = 2;"], at(4, 2)],
    [["V", "k", "="], at(4, 0), ["select a", "FROM t", "WHERE x = 1", "  AND y = 2;"], at(3, 0)],
    [["v", "j", "="], at(2, 3), ["SELECT a", "FROM t", "WHERE x = 1", "  and y=2;"], at(2, 0)],
  ]
  for (const [keys, cursor, text, to] of cases) {
    test(`${keys.join("")} formats those lines only, even inside a statement`, () => {
      const ui = openEditor(script, cursor)
      ui.press(...keys)
      const lines = script.split("\n")
      assert.deepEqual(buffer(ui).lines, [...lines.slice(0, 2), ...text, ...lines.slice(5)])
      assert.deepEqual(buffer(ui).cursor, to)
      assert.equal(ui.app.state.editor.vim.mode, "normal")
      assertOneStep(ui, script)
    })
  }
})
