import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { openUiTest, type UiTest } from "../../test/helpers/ui.ts"
import { openObject } from "./actions.ts"
import { openSample } from "./demo.ts"
import { Grid } from "./grid/grid.ts"
import { plainColumns, SyntheticSource } from "./grid/testing.ts"
import type { StoredRowRef } from "./queue/model.ts"
import { storedRow } from "./queue/projection.ts"
import { showApplied } from "./queued-rows.ts"
import type { AppState } from "./state.ts"
import { darkTheme } from "./theme.ts"

/** Opens `public.orders` in the grid, with the focus on it. */
async function openOrders(columns: number, rows: number): Promise<UiTest> {
  const ui = openUiTest({ columns, rows })
  ui.app.run(() => openSample(ui.app))
  await ui.settle()
  return ui
}

/** The row under the cursor of the grid, as an editing action refers to it. */
function rowUnderCursor({ grid, sources }: AppState) {
  const source = sources[0]
  const row = grid?.rowAt(grid.row)
  assert.ok(source !== undefined && row !== undefined)
  const stored = storedRow(source, row)
  assert.ok(stored !== null)
  return stored
}

function deleteRow(ui: UiTest): void {
  ui.update((state) => state.queue.delete(rowUnderCursor(state)))
}

function editStatus(ui: UiTest): void {
  ui.update((state) => {
    state.queue.update(rowUnderCursor(state), {
      column: "status",
      from: "paid",
      to: { kind: "value", value: "void" },
    })
  })
}

/** The marks in the gutter of the grid, by the id of their row. */
function marks(ui: UiTest): Record<string, string> {
  const found: Record<string, string> = {}
  for (const line of ui.terminal.screen()) {
    const [, mark, id] = /│ ([+~-]) ◻ +(\d+) /.exec(line) ?? []
    if (mark !== undefined && id !== undefined) {
      found[id] = mark
    }
  }
  return found
}

for (const [columns, rows] of [
  [80, 24],
  [160, 50],
] as const) {
  describe(`at ${columns}x${rows}`, () => {
    test("the list and the grid follow the changes queued from the grid", async () => {
      const ui = await openOrders(columns, rows)
      assert.deepEqual(marks(ui), {})
      editStatus(ui)
      ui.press("j")
      deleteRow(ui)
      assert.deepEqual(marks(ui), { 1064: "~", 1063: "-" })
      assert.match(ui.screen(), /─ 3 Changes \(2\) ─/)
      ui.press("g", "3")
      assert.match(ui.screen(), /│ ~ #1064 status: /)
      assert.match(ui.screen(), /│ - #1063 /)
    })

    test("dropping a change removes its mark in the grid, and undo brings it back", async () => {
      const ui = await openOrders(columns, rows)
      editStatus(ui)
      ui.press("j")
      deleteRow(ui)
      ui.press("g", "3", "x")
      assert.deepEqual(marks(ui), { 1063: "-" })
      ui.press("u")
      assert.deepEqual(marks(ui), { 1064: "~", 1063: "-" })
      ui.press("g", "6", "u")
      assert.deepEqual(marks(ui), { 1064: "~" })
      ui.press("ctrl+r")
      assert.deepEqual(marks(ui), { 1064: "~", 1063: "-" })
    })

    test("Enter goes to the row of the change", async () => {
      const ui = await openOrders(columns, rows)
      ui.press("4", "0", "j")
      deleteRow(ui)
      ui.press("g", "g", "g", "3", "enter")
      const { state } = ui.app
      assert.equal(state.focus, "results")
      assert.equal(state.grid?.row, 40)
      const at = ui.terminal.find("◻  1024")
      assert.ok(at)
      assert.equal(ui.terminal.cell(at.x + 3, at.y).bg, darkTheme.cursor)
    })

    test("Enter opens the table of the change when another one is on the screen", async () => {
      const ui = await openOrders(columns, rows)
      ui.update(({ queue }) => {
        const relation = { schema: "audit", name: "events" }
        queue.delete({ kind: "stored", relation, key: [{ column: "id", value: "7" }] })
      })
      ui.press("g", "3", "enter")
      await ui.settle()
      const { state } = ui.app
      assert.deepEqual(state.open, {
        kind: "table",
        relation: { schema: "audit", name: "events" },
      })
      assert.equal(state.focus, "results")
      assert.equal(state.editor.vim.buffer.text, "SELECT * FROM audit.events;")
      assert.match(ui.screen(), /◻ id pk {2}at .*actor/)
      assert.match(ui.screen(), /row 1 of ~48000000 · id bigint · /)
      // Its rows are there now: Enter goes to the one of the change.
      ui.press("g", "3", "enter")
      assert.equal(state.grid?.row, 6)
    })
  })
}

test("a row that is not loaded is explained", async () => {
  const ui = await openOrders(160, 50)
  ui.update(({ queue }) => {
    const relation = { schema: "public", name: "orders" }
    queue.delete({ kind: "stored", relation, key: [{ column: "id", value: "7" }] })
  })
  ui.press("g", "3", "enter")
  assert.match(ui.screen(), /Row #7 is not loaded\. Scroll to it\./)
  assert.equal(ui.app.state.focus, "results")
  assert.equal(ui.app.state.grid?.row, 0)
})

test("a statement that was typed stays in its buffer, and so do the rows", async () => {
  const ui = await openOrders(80, 24)
  editStatus(ui)
  ui.update(({ queue }) => {
    const relation = { schema: "audit", name: "events" }
    queue.delete({ kind: "stored", relation, key: [{ column: "id", value: "7" }] })
  })
  const { state } = ui.app
  const { grid } = state
  ui.press("j", "j", "g", "5", "d", "d", "g", "3", "G", "enter")
  assert.deepEqual(state.open, { kind: "table", relation: { schema: "audit", name: "events" } })
  assert.equal(state.grid, null)
  // The first change is about a table that is still open: its rows are there.
  ui.press("g", "3", "g", "g", "enter")
  assert.deepEqual(state.open, { kind: "table", relation: { schema: "public", name: "orders" } })
  assert.equal(state.editor.vim.buffer.text, "")
  assert.equal(state.grid, grid)
  assert.equal(grid?.row, 0)
  assert.equal(state.focus, "results")
})

test("a result that is not read again gets the rows the server returned", () => {
  const { app } = openUiTest()
  const { state } = app
  const source = new SyntheticSource(3, 3)
  const grid = new Grid({ source, columns: plainColumns(source), windowSize: 200, run: app.run })
  const relation = { schema: "public", name: "products" }
  const id = { column: "id", index: 0 }
  state.grid = grid
  state.sources = [{ relation, key: [id], columns: [id, { column: "price_with_tax", index: 2 }] }]
  const at = (value: string): StoredRowRef => {
    return { kind: "stored", relation, key: [{ column: "id", value }] }
  }
  state.queue.update(at("1"), { column: "price", from: "1", to: { kind: "value", value: "2" } })
  state.queue.delete(at("2"))
  const [update, removal] = state.queue.changes
  assert.ok(update !== undefined && removal !== undefined)
  const written = [
    { column: "id", value: "1" },
    { column: "price", value: "2.00" },
    { column: "price_with_tax", value: "2.40" },
  ]
  showApplied(state, [
    { changeId: update.id, row: written },
    { changeId: removal.id, row: null },
  ])
  const after = source.update
  assert.ok(after !== null)
  assert.deepEqual(after(["1", "twice", "1.20"]), ["1", "twice", "2.40"])
  assert.equal(after(["2", "gone", null]), null)
  assert.deepEqual(after(["3", "other", null]), ["3", "other", null])
  assert.deepEqual(after([null, "outer join", null]), [null, "outer join", null])
})

test("applied changes are read again in the buffers that are not on the screen too", async () => {
  const { app } = openUiTest()
  const { state } = app
  const relation = { schema: "public", name: "products" }
  const id = { column: "id", index: 0 }
  const makeSource = () => new SyntheticSource(3, 3)
  const behind = makeSource()
  const shown = makeSource()
  const makeGrid = (source: SyntheticSource) =>
    new Grid({ source, columns: plainColumns(source), windowSize: 200, run: app.run })
  openObject(state, { kind: "table", relation })
  state.grid = makeGrid(behind)
  state.sources = [{ relation, key: [id], columns: [id] }]
  openObject(state, { kind: "query", title: "scratch" })
  // The rows of this one come from no table.
  state.grid = makeGrid(shown)
  state.queue.delete({ kind: "stored", relation, key: [{ column: "id", value: "2" }] })
  const [removal] = state.queue.changes
  assert.ok(removal !== undefined)
  showApplied(state, [{ changeId: removal.id, row: null }])
  assert.equal(behind.update?.(["2", "gone", null]), null)
  assert.deepEqual(behind.update?.(["3", "other", null]), ["3", "other", null])
  assert.deepEqual(shown.update?.(["2", "mine", null]), ["2", "mine", null])
})
