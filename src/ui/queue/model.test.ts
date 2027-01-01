import assert from "node:assert/strict"
import { globSync, readFileSync } from "node:fs"
import { describe, test } from "node:test"
import { fileURLToPath } from "node:url"
import type { CellEdit, NewValue, RelationRef, Value } from "../../core/index.ts"
import { ChangeQueue, type RowRef, type StoredRowRef } from "./model.ts"

const orders: RelationRef = { schema: "public", name: "orders" }
const customers: RelationRef = { schema: "public", name: "customers" }

const byDefault: NewValue = { kind: "default" }
const value = (text: Value): NewValue => ({ kind: "value", value: text })
const row = (id: string, relation = orders): StoredRowRef => ({
  kind: "stored",
  relation,
  key: [{ column: "id", value: id }],
})
const edit = (column: string, from: Value, to: Value | NewValue): CellEdit => ({
  column,
  from,
  to: to !== null && typeof to === "object" ? to : value(to),
})

/** The queue without its ids, which most tests do not care about. */
const content = (queue: ChangeQueue) => queue.changes.map(({ id: _, ...change }) => change)

describe("editing a stored row", () => {
  test("queues one update with the original value", () => {
    const queue = new ChangeQueue()
    assert.ok(queue.update(row("1042"), edit("status", "paid", "refunded")))
    assert.deepEqual(content(queue), [
      {
        kind: "update",
        relation: orders,
        key: [{ column: "id", value: "1042" }],
        edits: [{ column: "status", from: "paid", to: value("refunded") }],
      },
    ])
  })

  test("gathers the cells of a row in one change, and keeps rows and tables apart", () => {
    const queue = new ChangeQueue()
    queue.update(row("1"), edit("status", "paid", "refunded"))
    queue.update(row("2"), edit("status", "paid", "shipped"))
    queue.update(row("1", customers), edit("name", "Ada", "Eve"))
    queue.update(row("1"), edit("total", "9.00", null))
    assert.deepEqual(
      queue.changes.map((change) => change.kind === "update" && change.edits.length),
      [2, 1, 1],
    )
  })

  test("keeps the first original value when a cell is edited twice", () => {
    const queue = new ChangeQueue()
    queue.update(row("1"), edit("status", "paid", "refunded"))
    // The row was read again in the meantime, and holds another value.
    queue.update(row("1"), edit("status", "pending", "shipped"))
    const change = queue.find(row("1"))
    assert.ok(change?.kind === "update")
    assert.deepEqual(change.edits, [{ column: "status", from: "paid", to: value("shipped") }])
    assert.equal(queue.changes.length, 1)
  })

  test("keeps the first values of a row that only its number finds", () => {
    const queue = new ChangeQueue()
    const read = (total: string): StoredRowRef => ({
      ...row("1"),
      original: [{ column: "total", value: total }],
    })
    queue.update(read("5"), edit("status", "paid", "refunded"))
    queue.update(read("6"), edit("total", "6", "7"))
    const change = queue.find(row("1"))
    assert.ok(change?.kind === "update")
    assert.deepEqual(change.original, [{ column: "total", value: "5" }])
    assert.equal(change.edits.length, 2)

    const other = new ChangeQueue()
    other.update(read("5"), edit("status", "paid", "refunded"))
    other.delete(row("1"), [
      { column: "status", value: "pending" },
      { column: "total", value: "6" },
    ])
    const [deletion] = other.changes
    assert.ok(deletion?.kind === "delete")
    assert.deepEqual(deletion.original, [
      { column: "status", value: "paid" },
      { column: "total", value: "5" },
    ])
  })

  test("removes the edit when the cell is set back to its original", () => {
    const queue = new ChangeQueue()
    queue.update(row("1"), edit("status", "paid", "refunded"))
    queue.update(row("1"), edit("total", null, "9.00"))
    assert.ok(queue.update(row("1"), edit("status", "paid", "paid")))
    const change = queue.find(row("1"))
    assert.ok(change?.kind === "update")
    assert.deepEqual(change.edits, [{ column: "total", from: null, to: value("9.00") }])

    assert.ok(queue.update(row("1"), edit("total", null, null)))
    assert.deepEqual(queue.changes, [])
    assert.equal(queue.find(row("1")), undefined)
  })

  test("tells NULL, empty text and the default apart", () => {
    const queue = new ChangeQueue()
    assert.ok(queue.update(row("1"), edit("note", null, "")))
    assert.ok(queue.update(row("1"), edit("note", null, byDefault)))
    assert.ok(!queue.update(row("1"), edit("note", null, byDefault)))
    assert.equal(queue.changes.length, 1)
    assert.ok(queue.update(row("1"), edit("note", null, null)))
    assert.equal(queue.changes.length, 0)
  })

  test("finds the row by its key, in whatever order its columns are given", () => {
    const queue = new ChangeQueue()
    const order = { column: "order_id", value: "1" }
    const line = { column: "line", value: "2" }
    queue.update({ ...row(""), key: [order, line] }, edit("quantity", "1", "3"))
    queue.update({ ...row(""), key: [line, order] }, edit("quantity", "1", "4"))
    assert.equal(queue.changes.length, 1)
    const other = [
      { column: "order_id", value: "2" },
      { column: "line", value: "1" },
    ]
    assert.equal(queue.find({ ...row(""), key: other }), undefined)
  })

  test("keeps the key that was read when a key column is edited", () => {
    const queue = new ChangeQueue()
    queue.update(row("1"), edit("id", "1", "7"))
    queue.update(row("1"), edit("status", "paid", "refunded"))
    assert.equal(queue.changes.length, 1)
    assert.equal(queue.find(row("7")), undefined)
  })
})

describe("new rows", () => {
  test("are queued with the values that are not defaults", () => {
    const queue = new ChangeQueue()
    const first = queue.insert(orders, [
      { column: "total", to: value("9.00") },
      { column: "status", to: byDefault },
    ])
    const second = queue.insert(orders)
    assert.notEqual(first.id, second.id)
    assert.deepEqual(content(queue), [
      { kind: "insert", relation: orders, values: [{ column: "total", to: value("9.00") }] },
      { kind: "insert", relation: orders, values: [] },
    ])
  })

  test("take edits in their insert", () => {
    const queue = new ChangeQueue()
    const added = queue.insert(orders, [{ column: "total", to: value("9.00") }])
    assert.ok(queue.update(added, edit("total", null, "10.00")))
    assert.ok(queue.update(added, edit("status", null, null)))
    assert.ok(!queue.update(added, edit("status", null, null)))
    assert.deepEqual(content(queue), [
      {
        kind: "insert",
        relation: orders,
        values: [
          { column: "total", to: value("10.00") },
          { column: "status", to: value(null) },
        ],
      },
    ])
    assert.ok(queue.update(added, edit("total", null, byDefault)))
    const change = queue.find(added)
    assert.ok(change?.kind === "insert")
    assert.deepEqual(change.values, [{ column: "status", to: value(null) }])
  })

  test("disappear when they are deleted, and cannot be edited then", () => {
    const queue = new ChangeQueue()
    const added = queue.insert(orders)
    queue.insert(customers)
    assert.ok(queue.delete(added))
    assert.deepEqual(content(queue), [{ kind: "insert", relation: customers, values: [] }])
    assert.ok(!queue.delete(added))
    assert.ok(!queue.update(added, edit("total", null, "1.00")))
  })
})

describe("deleting a stored row", () => {
  test("queues a deletion with the values that were read, the key apart", () => {
    const queue = new ChangeQueue()
    const original = [
      { column: "id", value: "1" },
      { column: "status", value: "paid" },
    ]
    assert.ok(queue.delete(row("1"), original))
    assert.deepEqual(content(queue), [
      {
        kind: "delete",
        relation: orders,
        key: [{ column: "id", value: "1" }],
        original: [{ column: "status", value: "paid" }],
      },
    ])
  })

  test("happens once, and the row cannot be edited afterwards", () => {
    const queue = new ChangeQueue()
    queue.delete(row("1"))
    assert.ok(!queue.delete(row("1")))
    assert.ok(!queue.update(row("1"), edit("status", "paid", "refunded")))
    assert.equal(queue.changes.length, 1)
  })

  test("replaces its update, keeps the first originals and goes to the end", () => {
    const queue = new ChangeQueue()
    queue.update(row("1"), edit("status", "paid", "refunded"))
    queue.update(row("1"), edit("total", "9.00", "8.00"))
    queue.delete(row("2"))
    queue.delete(row("1"), [{ column: "status", value: "pending" }])
    assert.equal(queue.changes.length, 2)
    const last = queue.changes[1]
    assert.ok(last?.kind === "delete")
    assert.deepEqual(last.original, [
      { column: "status", value: "paid" },
      { column: "total", value: "9.00" },
    ])
    queue.undo()
    assert.equal(queue.changes[0]?.kind, "update")
  })
})

describe("removing changes", () => {
  test("drops one change of any kind", () => {
    const queue = new ChangeQueue()
    queue.update(row("1"), edit("status", "paid", "refunded"))
    queue.delete(row("2"))
    queue.insert(orders)
    const [update, remove, insert] = queue.changes.map(({ id }) => id) as [string, string, string]
    assert.ok(queue.drop(remove))
    assert.equal(queue.find(row("2")), undefined)
    assert.ok(!queue.drop(remove))
    assert.ok(queue.drop(update))
    assert.ok(queue.drop(insert))
    assert.deepEqual(queue.changes, [])
  })

  test("discards everything in one step", () => {
    const queue = new ChangeQueue()
    assert.ok(!queue.discardAll())
    queue.delete(row("1"))
    queue.insert(orders)
    const before = queue.changes
    assert.ok(queue.discardAll())
    assert.deepEqual(queue.changes, [])
    assert.equal(queue.find(row("1")), undefined)
    assert.ok(queue.undo())
    assert.deepEqual(queue.changes, before)
    assert.equal(queue.find(row("1"))?.kind, "delete")
  })

  test("reset forgets the history too, and never gives an id again", () => {
    const queue = new ChangeQueue()
    const first = queue.insert(orders)
    queue.insert(orders)
    queue.undo()
    queue.reset()
    assert.deepEqual(queue.changes, [])
    assert.equal(queue.find(first), undefined)
    assert.ok(!queue.undo())
    assert.ok(!queue.redo())
    assert.notEqual(queue.insert(orders).id, first.id)
  })

  test("settle removes what was written for good, and keeps the rest", () => {
    const queue = new ChangeQueue()
    const written = queue.insert(orders)
    queue.delete(row("1"))
    const { revision } = queue
    queue.settle(new Set([written.id]))
    assert.deepEqual(
      queue.changes.map(({ kind }) => kind),
      ["delete"],
    )
    assert.equal(queue.find(written), undefined)
    assert.equal(queue.find(row("1"))?.kind, "delete")
    assert.notEqual(queue.revision, revision)
    assert.ok(!queue.undo())
  })
})

test("the revision is another one after every modification, and only then", () => {
  const queue = new ChangeQueue()
  const seen = new Set([queue.revision])
  const changes = (step: () => unknown) => {
    step()
    const known = seen.has(queue.revision)
    seen.add(queue.revision)
    return !known
  }
  assert.ok(!changes(() => queue.undo()))
  assert.ok(changes(() => queue.insert({ schema: "public", name: "orders" })))
  assert.ok(!changes(() => queue.drop("nothing")))
  assert.ok(changes(() => queue.undo()))
  assert.ok(changes(() => queue.redo()))
  assert.ok(changes(() => queue.discardAll()))
  assert.ok(changes(() => queue.reset()))
})

test("the number of the connection only changes with an empty queue and no history", () => {
  const queue = new ChangeQueue()
  assert.equal(queue.connectionId, 0)
  queue.startFor(1)
  queue.delete(row("1"))
  queue.delete(row("2"))
  queue.settle(new Set(["change-1"]))
  queue.reset()
  assert.equal(queue.connectionId, 1)
  queue.delete(row("3"))
  const { revision } = queue
  queue.startFor(2)
  assert.equal(queue.connectionId, 2)
  assert.deepEqual(queue.changes, [])
  assert.equal(queue.find(row("3")), undefined)
  assert.ok(!queue.undo())
  assert.notEqual(queue.revision, revision)
})

describe("undo and redo", () => {
  test("go one change at a time, and report when there is nothing left", () => {
    const queue = new ChangeQueue()
    assert.ok(!queue.undo())
    queue.delete(row("1"))
    queue.delete(row("2"))
    queue.delete(row("3"))
    assert.ok(queue.undo())
    assert.ok(queue.undo())
    assert.equal(queue.changes.length, 1)
    assert.ok(queue.undo())
    assert.ok(!queue.undo())
    assert.ok(queue.redo())
    assert.equal(queue.find(row("1"))?.kind, "delete")
  })

  test("a new change clears redo, but one without effect does not", () => {
    const queue = new ChangeQueue()
    queue.update(row("1"), edit("status", "paid", "refunded"))
    queue.delete(row("2"))
    queue.undo()
    assert.ok(!queue.update(row("1"), edit("status", "paid", "refunded")))
    assert.ok(!queue.update(row("3"), edit("status", "paid", "paid")))
    assert.ok(queue.redo())
    queue.undo()
    queue.insert(orders)
    assert.ok(!queue.redo())
  })

  test("return the same queue for random sequences of 200 operations", () => {
    for (let seed = 1; seed <= 50; seed++) {
      const { queue, random } = randomQueue(seed)
      // The queue after each step that can be undone, starting with the empty one.
      const states = [structuredClone(queue.changes)]
      for (let count = 0; count < 200; count++) {
        const before = structuredClone(queue.changes)
        const changed = operate(queue, random)
        const context = `seed ${seed}, operation ${count}`
        if (!changed) {
          assert.deepEqual(queue.changes, before, context)
          continue
        }
        states.push(structuredClone(queue.changes))
        checkInvariants(queue, context)
        // Some undone steps are done again, others are replaced by the next operation.
        const back = Math.min(random(4), states.length - 1)
        const again = random(back + 1)
        for (let step = 0; step < back; step++) {
          assert.ok(queue.undo(), context)
        }
        for (let step = 0; step < again; step++) {
          assert.ok(queue.redo(), context)
        }
        const at = states.length - 1 - back + again
        assert.deepEqual(queue.changes, states[at], context)
        if (random(4) === 0) {
          states.length = at + 1
          while (!operate(queue, random)) {
            // Until one has an effect, so that redo is cleared.
          }
          assert.ok(!queue.redo(), context)
          states.push(structuredClone(queue.changes))
        } else {
          while (queue.redo()) {
            // Back to the last state.
          }
        }
      }
      for (const state of states.toReversed().slice(1)) {
        assert.ok(queue.undo())
        assert.deepEqual(queue.changes, state, `undo with seed ${seed}`)
        checkInvariants(queue, `undo with seed ${seed}`)
      }
      assert.ok(!queue.undo())
      for (const state of states.slice(1)) {
        assert.ok(queue.redo())
        assert.deepEqual(queue.changes, state, `redo with seed ${seed}`)
        checkInvariants(queue, `redo with seed ${seed}`)
      }
      assert.ok(!queue.redo())
    }
  })
})

test("the queue imports nothing but the core", () => {
  const directory = fileURLToPath(new URL(".", import.meta.url))
  const files = globSync("**/!(*.test).ts", { cwd: directory })
  assert.ok(files.includes("model.ts"))
  for (const file of files) {
    const source = readFileSync(`${directory}/${file}`, "utf8")
    for (const [, target] of source.matchAll(/(?:from|import)\s*\(?\s*"(.+?)"/g)) {
      assert.match(target ?? "", /^(\.\/[\w-]+|\.\.\/\.\.\/core\/index)\.ts$/, file)
    }
  }
})

/** A queue and a generator of numbers below a limit, the same for the same seed (mulberry32). */
function randomQueue(seed: number) {
  let state = seed
  const random = (limit: number) => {
    state = (state + 0x6d2b79f5) | 0
    let mixed = Math.imul(state ^ (state >>> 15), state | 1)
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61)
    return ((mixed ^ (mixed >>> 14)) >>> 0) % limit
  }
  return { queue: new ChangeQueue(), random }
}

/** Does something at random. Few rows, columns and values, so that changes often meet. */
function operate(queue: ChangeQueue, random: (limit: number) => number): boolean {
  const pick = <T>(items: readonly T[]) => items[random(items.length)] as T
  const relation = pick([orders, customers])
  const added = queue.changes.filter(({ kind }) => kind === "insert")
  const target: RowRef =
    added.length > 0 && random(3) === 0
      ? { kind: "new", id: pick(added).id }
      : row(String(random(5)), relation)
  const to = pick([value("a"), value("b"), value(null), byDefault])
  switch (random(8)) {
    case 0:
      queue.insert(relation, [{ column: "a", to }])
      return true
    case 1:
    case 2:
      return queue.delete(target, [{ column: "a", value: "a" }])
    case 3:
      return queue.changes.length > 0 && queue.drop(pick(queue.changes).id)
    case 4:
      return random(10) === 0 && queue.discardAll()
    default:
      return queue.update(target, { column: pick(["a", "b"]), from: "a", to })
  }
}

/** There is one change per row, and each is found by its row. */
function checkInvariants(queue: ChangeQueue, context: string): void {
  const rows = new Set<string>()
  for (const change of queue.changes) {
    const target: RowRef =
      change.kind === "insert"
        ? { kind: "new", id: change.id }
        : { kind: "stored", relation: change.relation, key: change.key }
    assert.deepEqual(queue.find(target), change, context)
    rows.add(JSON.stringify(target))
    if (change.kind === "update") {
      assert.ok(change.edits.length > 0, context)
      assert.ok(
        change.edits.every(({ from, to }) => to.kind === "default" || to.value !== from),
        context,
      )
    }
  }
  assert.equal(rows.size, queue.changes.length, context)
  assert.equal(new Set(queue.changes.map(({ id }) => id)).size, queue.changes.length, context)
}
