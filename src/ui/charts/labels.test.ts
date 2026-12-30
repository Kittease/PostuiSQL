import assert from "node:assert/strict"
import { test } from "node:test"
import { widthOf } from "tui"
import { placeLabels } from "./labels.ts"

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
