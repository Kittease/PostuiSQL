import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { ChangeQueue } from "../queue/model.ts"
import { projectNewRows } from "../queue/projection.ts"
import { NewRowPlaces } from "./new-rows.ts"

const relation = { schema: "public", name: "t" }
const id = { column: "id", index: 0 }

/** A queue whose inserts have places, and what is on the first lines of a result of `rowCount` rows. */
function setUp(rowCount: number | null = 3) {
  const queue = new ChangeQueue()
  const source = { relation, key: [id], columns: [id] }
  const newRows = { revision: () => queue.revision, rows: () => projectNewRows(queue, source) }
  const places = new NewRowPlaces(newRows)
  const names = new Map<string, string>()
  const add = (...labels: string[]) =>
    labels.map((label) => {
      const added = queue.insert(relation).id
      names.set(added, label)
      return added
    })
  /** A number for a row of the result, a letter for a new one. */
  const lines = (from: NewRowPlaces = places) => {
    const shown: string[] = []
    for (let line = 0; line < (rowCount ?? 3) + from.count; line++) {
      const { kind, index } = from.onLine(line, rowCount)
      shown.push(kind === "new" ? (names.get(from.at(index)?.row.id ?? "") ?? "?") : String(index))
      const back = kind === "new" ? from.lineOf(index, rowCount) : from.lineOfRow(index, rowCount)
      assert.equal(back, line)
    }
    return shown.join("")
  }
  return { queue, places, newRows, add, lines }
}

describe("the places of new rows", () => {
  test("above and below a row", () => {
    const { places, add, lines } = setUp()
    assert.equal(lines(), "012")
    places.put(add("a", "b"), { side: "above", row: 1, beside: null })
    assert.equal(lines(), "0ab12")
    places.put(add("c"), { side: "above", row: 1, beside: null })
    assert.equal(lines(), "0abc12")
    places.put(add("d"), { side: "below", row: 0, beside: null })
    assert.equal(lines(), "0dabc12")
    places.put(add("e"), { side: "below", row: 2, beside: null })
    assert.equal(lines(), "0dabc12e")
  })

  test("above and below a new row", () => {
    const { places, add, lines } = setUp()
    const [a = ""] = add("a")
    places.put([a], { side: "above", row: 2, beside: null })
    places.put(add("b", "c"), { side: "above", row: 2, beside: a })
    places.put(add("d"), { side: "below", row: 2, beside: a })
    assert.equal(lines(), "01bcad2")
  })

  test("a row keeps its place while its insert is undone", () => {
    const { queue, places, add, lines } = setUp()
    places.put(add("a"), { side: "above", row: 1, beside: null })
    places.put(add("b"), { side: "above", row: 2, beside: null })
    queue.undo()
    queue.undo()
    assert.equal(lines(), "012")
    queue.redo()
    queue.redo()
    assert.equal(lines(), "0a1b2")
  })

  test("a row that was never placed is above the others", () => {
    const { places, add, lines } = setUp()
    places.put(add("a"), { side: "above", row: 0, beside: null })
    add("b", "c")
    assert.equal(lines(), "bca012")
  })

  test("another grid gets the same places", () => {
    const { places, newRows, add, lines } = setUp()
    places.put(add("a"), { side: "above", row: 1, beside: null })
    const next = new NewRowPlaces(newRows)
    next.takePlacesOf(places)
    assert.equal(lines(next), "0a12")
  })

  test("places past the end are at the end, once it is known", () => {
    for (const [count, expected] of [
      [2, "01a"],
      [0, "a"],
      [null, "012"],
    ] as const) {
      const { places, add, lines } = setUp(count)
      places.put(add("a"), { side: "above", row: 7, beside: null })
      assert.equal(count === null ? lines().slice(0, 3) : lines(), expected)
    }
  })

  test("without a source, there is no new row", () => {
    const places = new NewRowPlaces(null)
    assert.equal(places.count, 0)
    assert.deepEqual(places.onLine(4, null), { kind: "stored", index: 4 })
    assert.equal(places.at(0), null)
  })
})
