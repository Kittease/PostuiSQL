// The questions about the queue. What the other keys of the panel do is in `panels/changes.test.ts`.
import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { openUiTest, type UiTest } from "../../test/helpers/ui.ts"

function openWithChanges(columns: number, rows: number, count = 2): UiTest {
  const ui = openUiTest({ columns, rows })
  ui.update(({ queue }) => {
    for (let index = 0; index < count; index++) {
      queue.insert({ schema: "public", name: "orders" })
    }
  })
  return ui
}

const queued = (ui: UiTest) => ui.app.state.queue.changes.length

for (const [columns, rows] of [
  [80, 24],
  [160, 50],
] as const) {
  describe(`at ${columns}x${rows}`, () => {
    test("D drops every change once it is confirmed, and undo brings them back", async () => {
      const ui = openWithChanges(columns, rows)
      ui.press("g", "3", "D")
      await ui.settle()
      assert.match(ui.screen(), /Drop 2 changes from the queue\?/)
      ui.press("escape")
      await ui.settle()
      assert.equal(queued(ui), 2)
      ui.press("D")
      await ui.settle()
      ui.press("enter")
      await ui.settle()
      assert.equal(queued(ui), 0)
      assert.match(ui.screen(), /Nothing queued/)
      ui.press("u")
      assert.equal(queued(ui), 2)
    })
  })
}

test("D on an empty queue asks nothing", async () => {
  const ui = openUiTest()
  ui.press("g", "3", "D")
  await ui.settle()
  assert.match(ui.screen(), /There is nothing to discard\./)
})
