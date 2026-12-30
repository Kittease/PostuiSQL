import assert from "node:assert/strict"
import { test } from "node:test"
import { widthOf } from "tui"
import { viewText } from "./draw.ts"

const digits = "0123456789".repeat(10)

test("a text that fits is shown whole, wherever the cursor is", () => {
  for (let cursor = 0; cursor <= 5; cursor++) {
    const { before, after } = viewText("hello", cursor, 6)
    assert.deepEqual([before, after], ["hello".slice(0, cursor), "hello".slice(cursor)])
  }
})

test("a text that does not fit fills the field, around the cursor", () => {
  for (let cursor = 0; cursor <= digits.length; cursor++) {
    const { before, after } = viewText(digits, cursor, 21)
    assert.equal(widthOf(before + after), 20, `${cursor}`)
    assert.ok(digits.slice(0, cursor).endsWith(before) && digits.slice(cursor).startsWith(after))
  }
  assert.deepEqual(viewText(digits, 50, 21), { before: "0123456789", after: "0123456789" })
})

test("wide characters and escapes are never cut, nor wider than the field", () => {
  const text = "漢字\n🎉é\t".repeat(9)
  for (let columns = 0; columns < 30; columns++) {
    for (const cursor of [0, 2, 3, 5, text.length]) {
      const { before, after } = viewText(text, cursor, columns)
      assert.ok(widthOf(before + after) <= Math.max(0, columns - 1), `${columns} ${cursor}`)
      assert.doesNotMatch(before + after, /[\n\t]|^[nt]|\\$/)
    }
  }
})
