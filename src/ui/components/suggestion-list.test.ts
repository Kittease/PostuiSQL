import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { placePopup } from "./suggestion-list.ts"

describe("placePopup", () => {
  // A screen of 24 rows, whose last two are the bars.
  for (const [name, line, wanted, place] of [
    ["below the cursor", 1, 10, { y: 2, rows: 10 }],
    ["below, when it just fits", 11, 10, { y: 12, rows: 10 }],
    ["above, when it does not fit below", 12, 10, { y: 2, rows: 10 }],
    ["above, on the last line", 21, 10, { y: 11, rows: 10 }],
    ["below, cut, when there is less room above", 9, 20, { y: 10, rows: 12 }],
    ["above, cut, when there is less room below", 14, 20, { y: 0, rows: 14 }],
  ] as const) {
    test(name, () => assert.deepEqual(placePopup(line, wanted, 0, 22), place))
  }

  test("never covers the line of the cursor nor leaves the room there is", () => {
    for (let bottom = 1; bottom < 30; bottom++) {
      for (let line = 0; line < bottom; line++) {
        for (const wanted of [3, 10]) {
          const { y, rows } = placePopup(line, wanted, 0, bottom)
          assert.ok(y >= 0 && y + rows <= bottom, `${line} of ${bottom}`)
          assert.ok(y > line || y + rows <= line, `${line} of ${bottom}`)
        }
      }
    }
  })
})
