import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { openUiTest, shownTheme, type UiTest } from "../../../test/helpers/ui.ts"
import type { RelationRef } from "../../core/index.ts"
import type { ChangeQueue, StoredRowRef } from "../queue/model.ts"
import { cursorTheme } from "../theme.ts"

const orders: RelationRef = { schema: "public", name: "orders" }
const customers: RelationRef = { schema: "public", name: "customers" }

const row = (relation: RelationRef, id: string): StoredRowRef => ({
  kind: "stored",
  relation,
  key: [{ column: "id", value: id }],
})

function setStatus(queue: ChangeQueue, id: string, to: string): void {
  queue.update(row(orders, id), {
    column: "status",
    from: "paid",
    to: { kind: "value", value: to },
  })
}

/** Queues a change of each kind, in two tables, and gives the focus to the panel. */
function queueSome(ui: UiTest): void {
  ui.update(({ queue }) => {
    setStatus(queue, "1042", "void")
    queue.insert(customers, [{ column: "name", to: { kind: "value", value: "Ada" } }])
    queue.delete(row(orders, "1041"))
  })
  ui.press("g", "3")
}

/** The lines of the panel, without its border. */
function lines(ui: UiTest): string[] {
  const at = ui.terminal.find("3 Changes")
  assert.ok(at)
  const shown: string[] = []
  for (const line of ui.terminal.screen().slice(at.y + 1)) {
    if (line.startsWith("╰")) {
      break
    }
    const text = line.slice(2, line.indexOf("│", 1)).trimEnd()
    if (text !== "") {
      shown.push(text)
    }
  }
  return shown
}

for (const [columns, rows] of [
  [80, 24],
  [160, 50],
] as const) {
  describe(`at ${columns}x${rows}`, () => {
    test("an empty queue says so", () => {
      const ui = openUiTest({ columns, rows })
      ui.press("g", "3")
      assert.deepEqual(lines(ui), ["Nothing queued"])
      assert.match(ui.screen(), /─ 3 Changes ─/)
      assert.doesNotMatch(ui.screen(), /\d queued/)
    })

    test("the changes are listed by table, with a mark for each kind", () => {
      const ui = openUiTest({ columns, rows })
      queueSome(ui)
      assert.deepEqual(lines(ui), [
        "public.orders",
        columns === 80 ? "~ #1042 status: paid …" : "~ #1042 status: paid → void",
        "- #1041",
        "public.customers",
        "+ new row name: Ada",
      ])
      for (const [text, color] of [
        // Under the cursor.
        ["~ #1042", cursorTheme(shownTheme).changed],
        ["- #1041", shownTheme.removed],
        ["+ new row", shownTheme.added],
      ] as const) {
        const at = ui.terminal.find(text)
        assert.ok(at)
        assert.equal(ui.terminal.cell(at.x, at.y).fg, color, text)
      }
    })

    test("the title and the status line count the changes", () => {
      const ui = openUiTest({ columns, rows })
      queueSome(ui)
      assert.match(ui.screen(), /─ 3 Changes \(3\) ─/)
      assert.match(ui.screen(), /NORMAL {2}not connected {2}3 queued\n/)
      ui.update(({ queue }) => queue.reset())
      assert.match(ui.screen(), /─ 3 Changes ─/)
      assert.match(ui.screen(), /NORMAL {2}not connected\n/)
    })

    test("x drops the change under the cursor, or as many as the count", () => {
      const ui = openUiTest({ columns, rows })
      queueSome(ui)
      ui.press("j", "x")
      assert.deepEqual(lines(ui).slice(2), ["public.customers", "+ new row name: Ada"])
      ui.press("k", "9", "x")
      assert.deepEqual(lines(ui), ["Nothing queued"])
      ui.press("x")
      assert.deepEqual(lines(ui), ["Nothing queued"])
    })

    test("u and Ctrl+r undo and redo the steps of the queue", () => {
      const ui = openUiTest({ columns, rows })
      queueSome(ui)
      const before = lines(ui)
      ui.press("x")
      const after = lines(ui)
      ui.press("u")
      assert.deepEqual(lines(ui), before)
      ui.press("ctrl+r")
      assert.deepEqual(lines(ui), after)
      ui.press("9", "u")
      assert.deepEqual(lines(ui), ["Nothing queued"])
      ui.press("u")
      assert.match(ui.screen(), /There is nothing to undo\./)
      ui.advance(60_000)
      ui.press("9", "ctrl+r")
      assert.deepEqual(lines(ui), after)
      ui.press("ctrl+r")
      assert.match(ui.screen(), /There is nothing to redo\./)
    })
  })
}

test("the count of the status line stays when the names have to be cut", async () => {
  const ui = openUiTest({ columns: 60, rows: 16 })
  await ui.settle()
  queueSome(ui)
  ui.update((state) => {
    state.profile = state.profiles.items[2] ?? null
    state.open = { kind: "query", title: "a query whose name is far too long for this line" }
  })
  assert.match(ui.screen(), /NORMAL {2}shop-prod › a query.*… {3}READ-ONLY {3}3 queued *\n/)
})
