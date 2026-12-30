import assert from "node:assert/strict"
import { describe, test } from "node:test"
import type { Change, NewValue, Value } from "../core/index.ts"
import { changesFromCursor, changesList, describeChange } from "./changes.ts"
import type { StoredRowRef } from "./queue/model.ts"
import { createState } from "./state.ts"

const orders = { schema: "public", name: "orders" }
const events = { schema: "audit", name: "events" }
const byDefault: NewValue = { kind: "default" }
const value = (text: Value): NewValue => ({ kind: "value", value: text })
const row = (relation: typeof orders, id: string): StoredRowRef => ({
  kind: "stored",
  relation,
  key: [{ column: "id", value: id }],
})

describe("a change on one line", () => {
  const update = (column: string, from: Value, to: NewValue): Change => ({
    kind: "update",
    id: "change-1",
    relation: orders,
    key: [{ column: "id", value: "1042" }],
    edits: [{ column, from, to }],
  })

  test("an update has the key of the row and each value before and after", () => {
    assert.equal(
      describeChange(update("status", "paid", value("refunded"))),
      "#1042 status: paid → refunded",
    )
    assert.equal(
      describeChange({
        kind: "update",
        id: "change-1",
        relation: orders,
        key: [
          { column: "order_id", value: "7" },
          { column: "line", value: "2" },
        ],
        edits: [
          { column: "price", from: "9.00", to: value("8.50") },
          { column: "quantity", from: "1", to: value("3") },
        ],
      }),
      "#7,2 price: 9.00 → 8.50, quantity: 1 → 3",
    )
  })

  test("NULL, empty text and the default are told apart", () => {
    assert.equal(describeChange(update("note", null, value(""))), "#1042 note: NULL → ''")
    assert.equal(describeChange(update("note", "", byDefault)), "#1042 note: '' → DEFAULT")
  })

  test("a long value is cut and its line breaks are gone", () => {
    const text = `{\n\t"漢字": "${"x".repeat(1_000_000)}"}`
    const line = describeChange(update("items", text, value("{}")))
    assert.match(line, /^#1042 items: \{ {2}"漢字": "x+… → \{\}$/)
    assert.ok(line.length < 80)
  })

  test("a new row has its values, and a deleted one its key", () => {
    const insert: Change = {
      kind: "insert",
      id: "change-1",
      relation: orders,
      values: [
        { column: "customer_id", to: value("7") },
        { column: "status", to: value("paid") },
      ],
    }
    assert.equal(describeChange(insert), "new row customer_id: 7, status: paid")
    assert.equal(
      describeChange({ kind: "insert", id: "change-1", relation: orders, values: [] }),
      "new row",
    )
    const { relation, key } = row(orders, "1042")
    assert.equal(
      describeChange({ kind: "delete", id: "change-1", relation, key, original: [] }),
      "#1042",
    )
  })
})

test("the list groups the changes by table and follows the queue", () => {
  const state = createState()
  const labels = () => changesList(state).items.map(({ kind, label }) => `${kind} ${label}`)
  assert.deepEqual(labels(), [])
  state.queue.delete(row(orders, "1"))
  state.queue.delete(row(events, "5"))
  state.queue.delete(row(orders, "2"))
  assert.deepEqual(labels(), [
    "header public.orders",
    "item #1",
    "item #2",
    "header audit.events",
    "item #5",
  ])
  state.queue.undo()
  assert.deepEqual(labels(), ["header public.orders", "item #1", "header audit.events", "item #5"])
  state.queue.reset()
  assert.deepEqual(labels(), [])
})

test("changes are taken from the cursor down, across tables", () => {
  const state = createState()
  const taken = (count: number) =>
    changesFromCursor(state, count).map((change) => describeChange(change))
  assert.deepEqual(taken(2), [])
  state.queue.delete(row(orders, "1"))
  state.queue.delete(row(orders, "2"))
  state.queue.delete(row(events, "5"))
  assert.deepEqual(taken(1), ["#1"])
  assert.deepEqual(taken(3), ["#1", "#2", "#5"])
  changesList(state).cursor = 2
  assert.deepEqual(taken(9), ["#2", "#5"])
})
