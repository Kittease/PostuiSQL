// The review when an engine cannot undo everything: some of the changes stay written after a failure.
import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { openUiTest, type UiTest } from "../../../test/helpers/ui.ts"
import type { AppliedChange, ApplyFailure, RelationRef } from "../../core/index.ts"
import { openSample } from "../demo.ts"
import type { StoredRowRef } from "../queue/model.ts"

const orders: RelationRef = { schema: "public", name: "orders" }

const order = (id: string): StoredRowRef => ({
  kind: "stored",
  relation: orders,
  key: [{ column: "id", value: id }],
})

const kept =
  "1 change stays written in logs, which cannot undo it. The other changes were not made."

/** The review of an edit, a deletion and another edit, which the server will refuse. */
async function openReview(columns: number, rows: number): Promise<UiTest> {
  const ui = openUiTest({ columns, rows })
  ui.app.run(() => openSample(ui.app))
  await ui.settle()
  ui.update(({ queue }) => {
    const to = { kind: "value", value: "void" } as const
    queue.update(order("1064"), { column: "status", from: "paid", to })
    queue.delete(order("1063"), [{ column: "status", value: "refunded" }])
    queue.update(order("1062"), { column: "status", from: "refunded", to })
  })
  await press(ui, "g", "3", "a")
  return ui
}

async function press(ui: UiTest, ...keys: string[]): Promise<void> {
  ui.press(...keys)
  await ui.settle()
}

/** Makes the next application fail on a change, with others that stay written. */
function failWith(ui: UiTest, at: number | null, written: readonly AppliedChange[]): void {
  const { queue } = ui.app.state
  const failure: ApplyFailure = {
    ok: false,
    changeId: at === null ? null : (queue.changes[at]?.id ?? null),
    problem: "constraint",
    message: `It is refused. ${kept}`,
    column: null,
    error: null,
    written,
  }
  const { data } = ui.services
  const apply = data.apply.bind(data)
  data.apply = async () => {
    data.apply = apply
    return failure
  }
}

const idAt = (ui: UiTest, index: number) => ui.app.state.queue.changes[index]?.id ?? ""
/** The text on the screen without the borders and the ends of the lines. */
const prose = (ui: UiTest) => ui.screen().replace(/[│\s]+/g, " ")

for (const [columns, rows] of [
  [80, 24],
  [160, 50],
] as const) {
  describe(`at ${columns}x${rows}`, () => {
    test("what stays written leaves the queue, and the review has the rest", async () => {
      const ui = await openReview(columns, rows)
      const first = idAt(ui, 0)
      failWith(ui, 2, [{ changeId: first, row: [{ column: "status", value: "void" }] }])
      await press(ui, "enter")
      const { queue, review } = ui.app.state
      assert.deepEqual(
        queue.changes.map(({ kind }) => kind),
        ["delete", "update"],
      )
      assert.equal(queue.undo(), false)
      assert.equal(review?.statements.length, 2)
      assert.ok(prose(ui).includes(`It is refused. ${kept}`), ui.screen())
      assert.doesNotMatch(ui.screen(), /Nothing was written/)
      assert.match(ui.screen(), /Review 2 changes/)
      assert.match(ui.screen(), /! UPDATE/)
      // Only the rest is written the next time.
      await press(ui, "a")
      assert.deepEqual(
        ui.services.data.applied.map((changes) => changes.some(({ id }) => id === first)),
        [false],
      )
    })
  })
}

test("the review closes when nothing is left to apply", async () => {
  const ui = await openReview(80, 24)
  const written = [0, 1, 2].map(
    (index): AppliedChange => ({ changeId: idAt(ui, index), row: null }),
  )
  failWith(ui, 2, written)
  await press(ui, "enter")
  const { review, queue, notifications } = ui.app.state
  assert.equal(review, null)
  assert.equal(queue.changes.length, 0)
  assert.ok(notifications.some(({ message, level }) => level === "error" && message.includes(kept)))
})

test("a failure after a trigger wrote keeps the whole queue and the message of the engine", async () => {
  const ui = await openReview(80, 24)
  failWith(ui, 0, [])
  await press(ui, "enter")
  assert.equal(ui.app.state.queue.changes.length, 3)
  assert.doesNotMatch(ui.screen(), /Nothing was written/)
})
