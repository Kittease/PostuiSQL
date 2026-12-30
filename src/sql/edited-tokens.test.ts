import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { editedTexts } from "../../test/helpers/edited-texts.ts"
import { EditedTokens } from "./edited-tokens.ts"
import { tokenize } from "./tokenizer.ts"

test("the tokens of an edited text are those of the whole text", () => {
  for (let seed = 1; seed <= 40; seed++) {
    const edited = new EditedTokens()
    for (const text of editedTexts(seed, 100)) {
      assert.deepEqual(edited.read(text.split("\n")), tokenize(text), JSON.stringify(text))
    }
  }
})

describe("one edit", () => {
  for (const [name, before, after] of [
    ["an empty text", "", "select 1"],
    ["everything removed", "select 1\nfrom t", ""],
    ["the same text in another array", "select 1\n", "select 1\n"],
    ["a line added at the end", "select 1", "select 1\nfrom t"],
    ["a line removed at the end", "select 1\nfrom t", "select 1"],
    ["a quote that opens a string over what follows", "a\nb 'c'\nd", "a'\nb 'c'\nd"],
    ["a word that makes the next one a keyword", "x\ntime\nzone", "at\ntime\nzone"],
    ["a string that continues an escape string", "E'a'\n\n'\\'", "E'a'\n \n'\\'"],
  ] as const) {
    test(name, () => {
      const edited = new EditedTokens()
      edited.read(before.split("\n"))
      assert.deepEqual(edited.read(after.split("\n")), tokenize(after))
    })
  }
})

test("only the tokens around an edit are read again", () => {
  const lines = Array.from({ length: 1000 }, () => "select a, 'b' from c;")
  const edited = new EditedTokens()
  const before = edited.read(lines)
  const [first, last] = [before[0], before.at(-1)]
  const after = edited.read(lines.map((line, index) => (index === 500 ? `${line} -- d` : line)))
  assert.equal(after.length, before.length + 2)
  assert.equal(after[0], first)
  assert.equal(after.at(-1), last)
})
