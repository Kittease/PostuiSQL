import assert from "node:assert/strict"
import { describe, test } from "node:test"
import {
  apportion,
  decimalsOf,
  formatCompact,
  formatDigits,
  formatNumber,
  formatShort,
  tickFormat,
} from "./numbers.ts"

test("numbers have thousands separators and fixed decimals", () => {
  const cases: readonly [number, number, string][] = [
    [0, 0, "0"],
    [999, 0, "999"],
    [1204, 0, "1,204"],
    [-1234567.891, 2, "-1,234,567.89"],
    [0.5, 3, "0.500"],
    [-0.001, 1, "0.0"],
    [1e21, 0, "1e+21"],
  ]
  for (const [value, decimals, text] of cases) {
    assert.equal(formatNumber(value, decimals), text)
  }
})

test("short numbers have only the decimals they need", () => {
  const texts = [1204, 12.5, 2.71899, 0.1 + 0.2].map((value) => formatShort(value))
  assert.deepEqual(texts, ["1,204", "12.5", "2.72", "0.3"])
})

test("compact counts keep about three digits, and change unit when rounding does", () => {
  const cases: readonly [number, string][] = [
    [0, "0"],
    [999, "999"],
    [1000, "1.0k"],
    [12_400, "12.4k"],
    [99_949, "99.9k"],
    [99_950, "100k"],
    [999_499, "999k"],
    [999_500, "1.0M"],
    [48_000_000, "48.0M"],
    [7.25e12, "7.3T"],
  ]
  for (const [count, text] of cases) {
    assert.equal(formatCompact(count), text)
  }
})

test("the ticks of an axis share their unit and decimals", () => {
  const ticks = (step: number, count: number) => {
    const format = tickFormat(step, step * count)
    return Array.from({ length: count + 1 }, (_, index) => format(index * step))
  }
  assert.deepEqual(ticks(25, 3), ["0", "25", "50", "75"])
  assert.deepEqual(ticks(2.5, 2), ["0", "2.5", "5.0"])
  assert.deepEqual(ticks(0.05, 2), ["0", "0.05", "0.10"])
  assert.deepEqual(ticks(2500, 3), ["0", "2,500", "5,000", "7,500"])
  assert.deepEqual(ticks(20000, 2), ["0", "20k", "40k"])
  assert.deepEqual(ticks(500000, 3), ["0", "0.5M", "1.0M", "1.5M"])
  assert.deepEqual(ticks(2e9, 1), ["0", "2B"])
  assert.deepEqual(ticks(5e12, 1), ["0", "5T"])
  assert.deepEqual(ticks(2e18, 1), ["0", "2.0e+18"])
  assert.equal(tickFormat(20000, 40000)(-20000), "-20k")
})

test("units are split in proportion and none is lost", () => {
  assert.deepEqual(apportion([1, 1, 1], 100), [34, 33, 33])
  assert.deepEqual(apportion([5, 0, 5], 7), [4, 0, 3])
  assert.deepEqual(apportion([0, 0], 10), [0, 0])
  for (let count = 1; count <= 40; count++) {
    const sizes = Array.from({ length: count }, (_, index) => ((index * 7919) % 97) / 3 + 0.1)
    const parts = apportion(sizes, 640)
    const sum = sizes.reduce((total, size) => total + size, 0)
    assert.equal(
      parts.reduce((total, part) => total + part, 0),
      640,
    )
    for (const [index, part] of parts.entries()) {
      assert.ok(Math.abs(part - ((sizes[index] ?? 0) / sum) * 640) < 1)
    }
  }
})

describe("numbers written from the text of the server", () => {
  test("have separators and a fixed number of decimals", () => {
    const cases: readonly [string, number, string][] = [
      ["1204", 0, "1,204"],
      ["1204", 2, "1,204.00"],
      ["-1204.5", 2, "-1,204.50"],
      ["0.125", 2, "0.13"],
      ["-0.125", 2, "-0.13"],
      ["999.995", 2, "1,000.00"],
      ["9.5", 0, "10"],
      ["0.049", 1, "0.0"],
      ["-0.004", 2, "0.00"],
      ["1e-07", 2, "0.00"],
      ["1.5e+06", 1, "1,500,000.0"],
    ]
    for (const [text, decimals, expected] of cases) {
      assert.equal(formatDigits(text, decimals), expected, text)
    }
  })

  test("keep every digit", () => {
    assert.equal(formatDigits("9223372036854775807", 0), "9,223,372,036,854,775,807")
    assert.equal(formatDigits("90071992547409931.005", 2), "90,071,992,547,409,931.01")
  })

  test("stay as they are when they are not finite", () => {
    for (const text of ["NaN", "Infinity", "-Infinity", ""]) {
      assert.equal(formatDigits(text, 2), text)
    }
  })
})

test("without a mapping, numbers have the decimals of the server, two at most", () => {
  assert.equal(decimalsOf(["1", "20"]), 0)
  assert.equal(decimalsOf(["1", "2.5", "NaN"]), 1)
  assert.equal(decimalsOf(["10.50"]), 2)
  assert.equal(decimalsOf(["1.3333333333333333"]), 2)
  assert.equal(decimalsOf(["1e-07"]), 2)
  assert.equal(decimalsOf([]), 0)
})
