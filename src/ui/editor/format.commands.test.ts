import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { openUiTest, type UiTest } from "../../../test/helpers/ui.ts"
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

function run(ui: UiTest, line: string): void {
  ui.press(":")
  ui.terminal.type(line)
  ui.press("enter")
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

for (const [columns, rows] of [
  [80, 24],
  [160, 50],
] as const) {
  describe(`at ${columns}x${rows}`, () => {
    test(":format formats the whole text from any panel, as one undo step", () => {
      const ui = openEditor(unformatted, at(1, 5), columns, rows)
      ui.update((state) => focusPanel(state, "schema"))
      run(ui, "format")
      assert.equal(buffer(ui).text, formatted)
      assert.deepEqual(buffer(ui).cursor, at(0, 0))
      assert.match(ui.screen(), /3 {3}AND status = 'paid' -- paid only/)
      assert.deepEqual(ui.app.state.notifications, [])
      ui.update((state) => focusPanel(state, "sql"))
      ui.press("u")
      assert.equal(buffer(ui).text, unformatted)
      assert.equal(buffer(ui).undo(), false)
    })
  })
}

describe(":format", () => {
  test("ends a selection", () => {
    const ui = openEditor(unformatted)
    ui.press("V", "j")
    run(ui, "format")
    assert.equal(buffer(ui).text, formatted)
    assert.equal(ui.app.state.editor.vim.mode, "normal")
    assert.equal(buffer(ui).selection, undefined)
  })

  test("says when there is nothing to change, which is not an undo step", () => {
    const ui = openEditor(formatted, at(2, 0))
    run(ui, "format")
    assert.match(ui.screen(), /The SQL text is already formatted\./)
    assert.equal(buffer(ui).undo(), false)
  })

  test("takes nothing after its name", () => {
    const ui = openEditor(unformatted)
    run(ui, "format all")
    assert.match(ui.screen(), /:format takes nothing after it\./)
    assert.equal(buffer(ui).text, unformatted)
  })
})
