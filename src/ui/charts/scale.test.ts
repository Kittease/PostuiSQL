import assert from "node:assert/strict"
import { test } from "node:test"
import { eighthsOf, extentOf, fitScale, ticksOf } from "./scale.ts"

test("an extent holds zero and says whether the numbers are whole", () => {
  assert.deepEqual(extentOf([3, null, 8]), { high: 8, low: 0, whole: true })
  assert.deepEqual(extentOf([-3, 0.5]), { high: 0.5, low: -3, whole: false })
  assert.deepEqual(extentOf([]), { high: 0, low: 0, whole: true })
})

const highs = [0, 1, 3, 7, 9.99, 10, 97, 1234.5, 88412, 0.0021, 6.02e23, 1e300, 1e-300]

test("every value fits, with round ticks, in most of the height", () => {
  for (let rows = 2; rows <= 60; rows++) {
    for (const high of highs) {
      for (const low of [0, -high / 3, -high]) {
        const about = `${low} to ${high} in ${rows} rows`
        const scale = fitScale({ high, low, whole: false }, rows)
        assert.ok(scale, about)
        const { above, below, perRow, tickRows, step } = scale
        assert.equal(above + below, rows, about)
        assert.ok(high <= above * perRow * (1 + 1e-9), about)
        assert.ok(-low <= below * perRow * (1 + 1e-9), about)
        assert.ok(low < 0 || below === 0, about)
        assert.ok(Math.abs(perRow * tickRows - step) <= step * 1e-9, about)
        const mantissa = step / 10 ** Math.floor(Math.log10(step) + 1e-9)
        assert.ok(
          [1, 2, 2.5, 5].some((nice) => Math.abs(mantissa - nice) < 1e-6),
          `${about}: ${step}`,
        )
        if (rows >= 8 && high > 0) {
          assert.ok((high - low) / perRow >= rows * 0.6, `${about}: ${(high - low) / perRow}`)
        }
      }
    }
  }
})

test("whole numbers have whole ticks", () => {
  for (let rows = 1; rows <= 60; rows++) {
    for (const high of [1, 2, 3, 5, 12, 25]) {
      const scale = fitScale({ high, low: 0, whole: true }, rows)
      assert.ok(scale && Number.isInteger(scale.step), `${high} in ${rows} rows`)
    }
  }
})

test("numbers below zero only leave no row above", () => {
  const scale = fitScale({ high: 0, low: -40, whole: true }, 10)
  assert.deepEqual([scale?.above, scale?.below], [0, 10])
})

test("there must be a row on each side that has values", () => {
  assert.equal(fitScale({ high: 5, low: 0, whole: true }, 0), null)
  assert.equal(fitScale({ high: 5, low: -5, whole: true }, 1), null)
  assert.ok(fitScale({ high: 5, low: -5, whole: true }, 2))
})

test("ticks go from the bottom to the top through zero", () => {
  const ticks = ticksOf({ above: 5, below: 3, perRow: 5, tickRows: 2, step: 10 })
  assert.deepEqual(ticks, [
    { value: -10, row: -2 },
    { value: 0, row: 0 },
    { value: 10, row: 2 },
    { value: 20, row: 4 },
  ])
})

test("a value that is not zero is at least an eighth high", () => {
  assert.deepEqual(
    [0, 0.001, 1, -1, 10].map((value) => eighthsOf(value, 10)),
    [0, 1, 1, 1, 8],
  )
})
