import assert from "node:assert/strict"
import { test } from "node:test"
import { lineOfKey } from "./locate.ts"
import { parseTomlTree } from "./parse.ts"

const text = `# top
title = "x"
[a.b]
c = 1
d = { e = 2, f.g = 3 }

[[list]]
h = 4
`

const cases: [path: string[], line: number | null][] = [
  [["title"], 2],
  [["a"], 3],
  [["a", "b", "c"], 4],
  [["a", "b", "d", "f", "g"], 5],
  [["list"], 7],
  // The closest table that exists stands for a missing key.
  [["a", "b", "missing"], 3],
  [["a", "b", "d", "missing"], 5],
  [["title", "below a value"], 2],
  [["missing", "a"], null],
  [[], null],
]

for (const [path, line] of cases) {
  test(`finds the line of ${path.join(".") || "nothing"}`, () => {
    assert.equal(lineOfKey(text, parseTomlTree(text, "a.toml"), path), line)
  })
}

test("counts Windows line ends once", () => {
  const windows = text.replaceAll("\n", "\r\n")
  assert.equal(lineOfKey(windows, parseTomlTree(windows, "a.toml"), ["a", "b", "c"]), 4)
})
