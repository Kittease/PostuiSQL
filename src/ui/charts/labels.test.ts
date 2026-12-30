import assert from "node:assert/strict"
import { test } from "node:test"
import { widthOf } from "tui"
import { placeLabels, placePoints } from "./labels.ts"

const textsOf = (labels: readonly string[], slot: number) =>
  placeLabels(labels, slot).map(({ text }) => text)

test("labels are centred under their category", () => {
  assert.deepEqual(placeLabels(["a", "bcd", "漢字"], 7), [
    { column: 3, text: "a" },
    { column: 9, text: "bcd" },
    { column: 15, text: "漢字" },
  ])
})

test("labels are cut while they can be told apart", () => {
  assert.deepEqual(textsOf(["paid", "shipped", "refunded"], 5), ["paid", "shi…", "ref…"])
})

test("fewer labels are shown rather than the same one twice", () => {
  const months = ["2026-01", "2026-02", "2026-03", "2026-04"]
  assert.deepEqual(textsOf(months, 8), months)
  assert.deepEqual(textsOf(months, 5), ["2026-01", "2026-03"])
  assert.deepEqual(textsOf(["Jan", "Feb", "Mar", "Apr", "May"], 2), ["Jan", "Mar"])
})

test("a line break does not leave the row of the labels", () => {
  assert.deepEqual(textsOf(["a\n b", ""], 6), ["a b"])
})

test("labels never touch and never leave the chart", () => {
  for (const names of [
    Array.from({ length: 60 }, (_, index) => `category ${index}`),
    Array.from({ length: 31 }, (_, index) => `${index + 1}`),
    Array.from({ length: 9 }, (_, index) => "漢".repeat(index)),
  ]) {
    for (let slot = 1; slot <= 14; slot++) {
      let end = -1
      for (const { column, text } of placeLabels(names, slot)) {
        assert.ok(column > end, `${text} at slot ${slot}`)
        end = column + widthOf(text)
      }
      assert.ok(end <= names.length * slot)
    }
  }
})

test("names of points are under them, and moved inside at the edges", () => {
  const labels = placePoints(["Jan", "Feb", "Mar"], 21, (index) => index * 10)
  assert.deepEqual(labels, [
    { column: 0, text: "Jan" },
    { column: 9, text: "Feb" },
    { column: 18, text: "Mar" },
  ])
})

test("names of points are one in every few when they would touch, and stay distinct", () => {
  const months = Array.from({ length: 12 }, (_, index) => `2026-${index + 1}`)
  const place = (columns: number) =>
    placePoints(months, columns, (index) => Math.round((index / 11) * (columns - 1)))
  for (let columns = 1; columns <= 120; columns++) {
    let free = 0
    for (const { column, text } of place(columns)) {
      const start = text.replace("…", "")
      assert.ok(column >= free && months.some((month) => month.startsWith(start)), text)
      free = column + text.length + 1
    }
    assert.ok(free - 1 <= columns)
  }
  assert.equal(place(120).length, 12)
  assert.ok(place(40).length > 2)
})
