import assert from "node:assert/strict"
import { test } from "node:test"
import { visible, visibleLines } from "./index.ts"

test("control characters become escapes", () => {
  assert.equal(visible("a\nb\tc\r\n"), "a\\nb\\tc\\r\\n")
  assert.equal(visible("\x1b[31m\x00\x7f\x85"), "\\x1b[31m\\x00\\x7f\\x85")
})

test("characters that reorder or break the line become escapes", () => {
  assert.equal(visible("a\u202eb\u2069c\u2028d"), "a\\u202eb\\u2069c\\u2028d")
})

test("any other text stays as it is", () => {
  for (const text of ["", "plain \\n", "日本語", "e\u0301", "👩‍👩‍👧", "العربية", "🇫🇷"]) {
    assert.equal(visible(text), text)
  }
})

test("a text of several lines keeps its lines and its tabs", () => {
  assert.equal(visibleLines("a\r\n\tb\x1b[31m\n"), "a\n\tb\\x1b[31m\n")
})
