import assert from "node:assert/strict"
import { test } from "node:test"
import { lineOfCopy, rowsOfCopy } from "./copy-rows.ts"

const read = (text: string) => rowsOfCopy(Buffer.from(text, "utf8"))

test("a piece gives its rows, with NULL apart from an empty text", () => {
  assert.deepEqual(read("1\té 😀\n2\t\n3\t\\N\n"), [
    ["1", "é 😀"],
    ["2", ""],
    ["3", null],
  ])
  assert.deepEqual(read("\n\\N\n"), [[""], [null]])
  assert.deepEqual(read(""), [])
})

test("what the server escapes is the value again", () => {
  assert.deepEqual(read("a\\tb\\nc\\rd\\be\\ff\\vg\n"), [["a\tb\nc\rd\be\ff\vg"]])
  // The texts \N, \. and \n, and a backslash before a real line break.
  assert.deepEqual(read("\\\\N\t\\\\.\t\\\\n\t\\\\\\n\n"), [["\\N", "\\.", "\\n", "\\\n"]])
  assert.deepEqual(read("\\\\x00ff\tx\\\\\n"), [["\\x00ff", "x\\"]])
})

test("a row is written on one line, and is the same when it is read", () => {
  assert.equal(lineOfCopy(["1", null, "", "a\tb\nc\rd\\N"]), "1\t\\N\t\ta\\tb\\nc\\rd\\\\N\n")
  const rows = [
    ["\\N", "\\.", "\\n", "\\\n", "\\\\"],
    [null, "", "é 😀", "\b\f\v", "\r\n"],
  ]
  assert.deepEqual(read(rows.map(lineOfCopy).join("")), rows)
  assert.deepEqual(read(lineOfCopy([""]) + lineOfCopy([null])), [[""], [null]])
})
