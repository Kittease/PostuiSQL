import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { widthOf } from "tui"
import { parseTime, placeTimes, timesOf } from "./dates.ts"
import type { PlacedLabel } from "./labels.ts"

const day = 86_400_000

describe("reading dates", () => {
  test("dates and timestamps are read as the server writes them", () => {
    assert.equal(parseTime("2026-12-30"), Date.UTC(2026, 11, 30))
    assert.equal(parseTime("2026-12-30 13:45:30"), Date.UTC(2026, 11, 30, 13, 45, 30))
    assert.equal(parseTime("2026-12-30T13:45Z"), Date.UTC(2026, 11, 30, 13, 45))
    assert.equal(parseTime("2024-02-29 00:00:00.123456"), Date.UTC(2024, 1, 29, 0, 0, 0, 123))
    assert.equal(new Date(parseTime("0050-01-01") ?? 0).getUTCFullYear(), 50)
  })

  test("an offset does not change the hour that is shown", () => {
    const time = Date.UTC(2026, 2, 29, 3)
    for (const zone of ["", "+02", "-03:30", "+00:09:21"]) {
      assert.equal(parseTime(`2026-03-29 03:00:00${zone}`), time)
    }
  })

  test("anything else is not a date", () => {
    for (const text of [
      "",
      "NULL",
      "infinity",
      "2026",
      "2026-01",
      "2026-13-01",
      "2026-02-30",
      "2026-01-01 24:00",
      "2026-01-01 10:60",
      "0044-03-15 BC",
      "01/02/2026",
      "2026-01-01 and more",
    ]) {
      assert.equal(parseTime(text), null, text)
    }
  })

  test("categories have times when all of them are dates", () => {
    assert.deepEqual(timesOf(["2026-01-02", "2026-01-01"]), [
      Date.UTC(2026, 0, 2),
      Date.UTC(2026, 0, 1),
    ])
    assert.equal(timesOf(["2026-01-02", "NULL"]), null)
    assert.equal(timesOf([]), null)
  })
})

/** The labels between two dates, the first and last ones at the edges. */
function place(texts: readonly string[], columns: number): readonly PlacedLabel[] {
  const times = texts.map((text) => parseTime(text) ?? 0)
  const first = Math.min(...times)
  const range = Math.max(...times) - first
  return placeTimes(times, columns, (time) =>
    range === 0 ? columns >> 1 : Math.round(((time - first) / range) * (columns - 1)),
  )
}

function textsOf(from: string, to: string, columns: number): string[] {
  return place([from, to], columns).map(({ text }) => text)
}

describe("ticks", () => {
  test("follow the range, and say what changed since the last one", () => {
    assert.deepEqual(textsOf("2026-03-15 09:00:10", "2026-03-15 09:01:10", 60), [
      "Mar 15 2026 09:00:15",
      "09:00:45",
      "09:01:00",
    ])
    assert.deepEqual(textsOf("2026-03-14 18:00", "2026-03-15 18:00", 90), [
      "Mar 14 2026 18:00",
      "Mar 15",
      "03:00",
      "06:00",
      "09:00",
      "12:00",
      "15:00",
      "18:00",
    ])
    assert.deepEqual(textsOf("2026-12-28", "2027-01-03", 80), [
      "Dec 28 2026",
      "Dec 30",
      "Dec 31",
      "Jan 1 2027",
      "Jan 2",
      "Jan 3",
    ])
    assert.deepEqual(textsOf("2025-11-05", "2026-04-20", 60), [
      "Dec 2025",
      "Jan 2026",
      "Feb",
      "Mar",
      "Apr",
    ])
    assert.deepEqual(textsOf("1998-05-05", "2026-04-20", 60), [
      "2000",
      "2005",
      "2010",
      "2015",
      "2020",
      "2025",
    ])
  })

  test("without a year or a day are hidden by a longer one that says it", () => {
    assert.deepEqual(textsOf("2025-10-01", "2026-06-01", 48), [
      "Oct 2025",
      "Jan 2026",
      "Mar",
      "Apr",
      "May",
      "Jun",
    ])
  })

  test("start from the next day when the first label would touch it", () => {
    assert.deepEqual(textsOf("2026-03-14 18:00", "2026-03-15 18:00", 60), [
      "Mar 15 2026",
      "06:00",
      "12:00",
      "18:00",
    ])
  })

  test("weeks start on Monday", () => {
    // March 2, 2026 is a Monday.
    assert.deepEqual(textsOf("2026-03-01", "2026-03-31", 60), [
      "Mar 2 2026",
      "Mar 9",
      "Mar 16",
      "Mar 23",
      "Mar 30",
    ])
  })

  test("are not finer than the dates", () => {
    assert.deepEqual(textsOf("2026-03-01", "2026-03-02", 160), ["Mar 1 2026", "Mar 2"])
    assert.deepEqual(textsOf("2026-03-01", "2026-04-01", 160), ["Mar 2026", "Apr"])
    assert.deepEqual(textsOf("2026-01-01", "2028-01-01", 160), ["2026", "2027", "2028"])
    assert.deepEqual(textsOf("2026-01-01 10:00", "2026-01-01 10:02", 160), [
      "Jan 1 2026 10:00",
      "10:01",
      "10:02",
    ])
  })

  test("are the first and the last dates when round ones do not fit", () => {
    assert.deepEqual(textsOf("2026-03-03", "2026-03-27", 18), ["Mar 3 2026", "Mar 27"])
    assert.deepEqual(textsOf("2026-03-03", "2026-03-27", 12), ["Mar 3 2026"])
    assert.deepEqual(textsOf("2026-03-03", "2026-03-27", 9), [])
    assert.deepEqual(textsOf("2026-03-03", "2026-03-03", 40), ["Mar 3 2026"])
  })

  test("never overlap, touch or leave the axis", () => {
    const start = Date.UTC(2023, 9, 17, 5, 41, 7)
    const times = (range: number) => [start, start + Math.round(range / 3), start + range]
    for (let columns = 1; columns <= 160; columns++) {
      // From half a second to several thousand years.
      for (let range = 500; range < 1e14; range *= 1.9) {
        for (const unit of [1, 1000, day]) {
          const rounded = times(range).map((time) => Math.floor(time / unit) * unit)
          const [first = 0] = rounded
          const whole = (rounded.at(-1) ?? 0) - first
          const labels = placeTimes(rounded, columns, (time) =>
            whole === 0 ? columns >> 1 : Math.round(((time - first) / whole) * (columns - 1)),
          )
          const about = `${range} ms in ${columns} columns: ${JSON.stringify(labels)}`
          let free = 0
          for (const { column, text } of labels) {
            assert.ok(column >= free && text !== "", about)
            free = column + widthOf(text) + 2
          }
          assert.ok(free - 2 <= columns, about)
          assert.ok(columns < 20 || labels.length > 0, about)
        }
      }
    }
  })

  test("are under their time, or moved inside at an edge", () => {
    const labels = place(["2026-01-01", "2026-06-01", "2026-12-01"], 101)
    // Beside the year of January, there is no room for February.
    assert.equal(
      labels.map(({ text }) => text).join(" "),
      `Jan 2026 ${"Mar Apr May Jun Jul Aug Sep Oct Nov Dec"}`,
    )
    for (const { column, text } of labels) {
      const month = "JanFebMarAprMayJunJulAugSepOctNovDec".indexOf(text.slice(0, 3)) / 3
      const share = (Date.UTC(2026, month, 1) - Date.UTC(2026, 0, 1)) / (334 * day)
      const center = Math.round(share * 100)
      const middle = center - (widthOf(text) >> 1)
      assert.equal(column, Math.max(0, Math.min(101 - widthOf(text), middle)))
    }
  })
})
