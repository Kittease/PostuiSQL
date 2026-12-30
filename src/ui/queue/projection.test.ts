import assert from "node:assert/strict"
import { describe, test } from "node:test"
import type { NewValue, RelationRef, Row, Value } from "../../core/index.ts"
import { ChangeQueue, type StoredRowRef } from "./model.ts"
import {
  type ProjectedRow,
  projectNewRows,
  projectRow,
  type RowSource,
  storedRow,
  summarizeByTable,
} from "./projection.ts"

const orders: RelationRef = { schema: "public", name: "orders" }
const customers: RelationRef = { schema: "public", name: "customers" }

const byDefault: NewValue = { kind: "default" }
const value = (text: Value): NewValue => ({ kind: "value", value: text })

/** `select id, status, total from orders` */
const table: RowSource = {
  relation: orders,
  key: [{ column: "id", index: 0 }],
  columns: [
    { column: "id", index: 0 },
    { column: "status", index: 1 },
    { column: "total", index: 2 },
  ],
}
const first: Row = ["1", "paid", "9.00"]
const second: Row = ["2", "pending", "5.00"]

/** `select o.id, o.status, c.id, c.name, o.status from orders o left join customers c ...` */
const join: readonly RowSource[] = [
  {
    relation: orders,
    key: [{ column: "id", index: 0 }],
    columns: [
      { column: "id", index: 0 },
      { column: "status", index: 1 },
      { column: "status", index: 4 },
    ],
  },
  {
    relation: customers,
    key: [{ column: "id", index: 2 }],
    columns: [
      { column: "id", index: 2 },
      { column: "name", index: 3 },
    ],
  },
]

const refer = (source: RowSource | undefined, row: Row): StoredRowRef => {
  const stored = source === undefined ? null : storedRow(source, row)
  assert.ok(stored)
  return stored
}
const seen = ({ mark, overlay }: ProjectedRow) => ({ mark, overlay: [...overlay] })

describe("projecting onto the rows of a result", () => {
  test("leaves rows without a change alone", () => {
    const queue = new ChangeQueue()
    assert.deepEqual(seen(projectRow(queue, [table], first)), { mark: null, overlay: [] })
    queue.delete(refer(table, second))
    assert.deepEqual(seen(projectRow(queue, [table], first)), { mark: null, overlay: [] })
  })

  test("marks a changed row and reports its new values, until undo", () => {
    const queue = new ChangeQueue()
    const row = refer(table, first)
    queue.update(row, { column: "status", from: "paid", to: value("refunded") })
    queue.update(row, { column: "total", from: "9.00", to: byDefault })
    const changed = {
      mark: "changed",
      overlay: [
        [1, value("refunded")],
        [2, byDefault],
      ],
    }
    assert.deepEqual(seen(projectRow(queue, [table], first)), changed)
    queue.undo()
    queue.undo()
    assert.equal(projectRow(queue, [table], first).mark, null)
    queue.redo()
    queue.redo()
    assert.deepEqual(seen(projectRow(queue, [table], first)), changed)
  })

  test("overlays NULL as a value", () => {
    const queue = new ChangeQueue()
    queue.update(refer(table, first), { column: "status", from: "paid", to: value(null) })
    assert.deepEqual(projectRow(queue, [table], first).overlay.get(1), value(null))
  })

  test("marks a deleted row, with the values that were read", () => {
    const queue = new ChangeQueue()
    const row = refer(table, first)
    queue.update(row, { column: "status", from: "paid", to: value("refunded") })
    queue.delete(row)
    assert.deepEqual(seen(projectRow(queue, [table], first)), { mark: "deleted", overlay: [] })
  })

  test("marks a row whose changed column is not in the result", () => {
    const queue = new ChangeQueue()
    queue.update(refer(table, first), { column: "currency", from: "EUR", to: value("USD") })
    assert.deepEqual(seen(projectRow(queue, [table], first)), { mark: "changed", overlay: [] })
  })

  test("applies the changes of every source of a join", () => {
    const queue = new ChangeQueue()
    const row: Row = ["1", "paid", "17", "Ada", "paid"]
    queue.update(refer(join[1], row), { column: "name", from: "Ada", to: value("Eve") })
    queue.update(refer(join[0], row), { column: "status", from: "paid", to: value("shipped") })
    assert.deepEqual(seen(projectRow(queue, join, row)), {
      mark: "changed",
      overlay: [
        [1, value("shipped")],
        [4, value("shipped")],
        [3, value("Eve")],
      ],
    })
    queue.delete(refer(join[0], row))
    assert.deepEqual(seen(projectRow(queue, join, row)), {
      mark: "deleted",
      overlay: [[3, value("Eve")]],
    })
  })

  test("finds no source behind an outer join without a match, or without a key", () => {
    const row: Row = ["1", "paid", null, null, "paid"]
    const queue = new ChangeQueue()
    queue.insert(customers)
    assert.equal(storedRow(join[1] as RowSource, row), null)
    assert.equal(projectRow(queue, join, row).mark, null)
    assert.equal(storedRow({ ...table, key: [] }, row), null)
  })
})

describe("projecting new rows", () => {
  test("gives those of the table, with a value or a default in every column", () => {
    const queue = new ChangeQueue()
    const added = queue.insert(orders, [
      { column: "status", to: value("paid") },
      { column: "currency", to: value("USD") },
    ])
    queue.insert(customers)
    queue.insert({ schema: "archive", name: "orders" })
    queue.update(added, { column: "total", from: null, to: value(null) })
    const rows = projectNewRows(queue, table)
    assert.deepEqual(
      rows.map(({ row, ...projected }) => ({ row, ...seen(projected) })),
      [
        {
          row: added,
          mark: "new",
          overlay: [
            [0, byDefault],
            [1, value("paid")],
            [2, value(null)],
          ],
        },
      ],
    )
    queue.delete(added)
    assert.deepEqual(projectNewRows(queue, table), [])
  })
})

describe("summaries", () => {
  test("count the changes of each table by kind, in the order of the queue", () => {
    const queue = new ChangeQueue()
    queue.update(refer(table, first), { column: "status", from: "paid", to: value("refunded") })
    queue.insert(customers)
    queue.delete(refer(table, second))
    queue.insert(orders)
    queue.insert(orders)
    queue.insert({ schema: "archive", name: "orders" })
    const [a, b, c, d, e, f] = queue.changes
    assert.deepEqual(summarizeByTable(queue.changes), [
      { relation: orders, inserts: 2, updates: 1, deletes: 1, changes: [a, c, d, e] },
      { relation: customers, inserts: 1, updates: 0, deletes: 0, changes: [b] },
      {
        relation: { schema: "archive", name: "orders" },
        inserts: 1,
        updates: 0,
        deletes: 0,
        changes: [f],
      },
    ])
    assert.deepEqual(summarizeByTable([]), [])
  })
})
