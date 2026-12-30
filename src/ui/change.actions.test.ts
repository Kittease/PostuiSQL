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

    test("quitting with queued changes offers to apply, discard or stay", async () => {
      const ui = openWithChanges(columns, rows)
      ui.press("q")
      await ui.settle()
      const screen = ui.screen()
      assert.match(screen, /2 changes not written to the database yet\./)
      for (const choice of ["Review and apply them", "Discard them and quit", "Stay"]) {
        assert.ok(screen.includes(choice), choice)
      }
      assert.equal(ui.stops(), 0)
    })

    test("staying keeps the queue and the interface", async () => {
      for (const keys of [["escape"], ["j", "j", "enter"]]) {
        const ui = openWithChanges(columns, rows)
        ui.press("q")
        await ui.settle()
        ui.press(...keys)
        await ui.settle()
        assert.equal(ui.stops(), 0, keys.join(" "))
        assert.equal(queued(ui), 2)
        assert.equal(ui.app.state.focus, "profiles")
      }
    })

    test("applying goes to the changes", async () => {
      const ui = openWithChanges(columns, rows)
      ui.press("q")
      await ui.settle()
      ui.press("enter")
      await ui.settle()
      assert.equal(ui.stops(), 0)
      assert.equal(queued(ui), 2)
      assert.equal(ui.app.state.focus, "changes")
    })

    test("discarding quits", async () => {
      const ui = openWithChanges(columns, rows, 1)
      ui.press("q")
      await ui.settle()
      assert.match(ui.screen(), /1 change not written/)
      ui.press("j", "enter")
      await ui.settle()
      assert.equal(ui.stops(), 1)
      assert.equal(queued(ui), 0)
    })
  })
}

test("an empty queue asks nothing", async () => {
  const ui = openUiTest()
  ui.press("g", "3", "D")
  await ui.settle()
  assert.match(ui.screen(), /There is nothing to discard\./)
  ui.press("q")
  assert.equal(ui.stops(), 1)
})

test("after discarding, the other guards are still asked", async () => {
  const ui = openWithChanges(80, 24)
  ui.app.guardQuit(() => false)
  ui.press("q")
  await ui.settle()
  ui.press("j", "enter")
  await ui.settle()
  assert.equal(ui.stops(), 0)
})
