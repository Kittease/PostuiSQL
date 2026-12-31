import assert from "node:assert/strict"
import { test } from "node:test"
import { widthOf } from "tui"
import type { Column } from "../engines/postgresql/exports.ts"
import { type Row, writeAll } from "../io/rows.ts"
import type { TableWriterOptions } from "./table.ts"
import { tableWriter, textColumns } from "./testing.ts"

const id: Column = { name: "id", typeOid: 23 }

function table(columns: Column[], rows: Row[], options?: TableWriterOptions): string {
  return writeAll(tableWriter(columns, options), rows)
}

test("aligns columns by display width, numbers to the right", () => {
  const rows = [
    ["1", "漢字", "x"],
    ["1000", "a", null],
  ]
  assert.equal(
    table([id, ...textColumns("name", "note")], rows),
    ["  id  name  note", "----  ----  ----", "   1  漢字  x", "1000  a     NULL", ""].join("\n"),
  )
})

test("prints the heading without rows", () => {
  assert.equal(table([id], []), "id\n--\n")
})

test("never cuts a value without a terminal width", () => {
  const long = "x".repeat(5000)
  assert.ok(table(textColumns("a", "b"), [[long, long]]).includes(`${long}  ${long}\n`))
})

test("fits every line in the terminal width, narrowing the widest columns first", () => {
  const rows = [
    ["1", "short", "漢字".repeat(50)],
    ["2", "other", "x".repeat(200)],
  ]
  const lines = table([id, ...textColumns("name", "note")], rows, { width: 40 })
    .trimEnd()
    .split("\n")
  assert.ok(lines.every((line) => widthOf(line) <= 40))
  assert.match(lines[2] ?? "", /^ 1 {2}short {2}漢字.*…$/)
  assert.equal(widthOf(lines[3] ?? ""), 40)
})

test("cuts the line when there are too many columns for the terminal", () => {
  const names = Array.from({ length: 30 }, (_, index) => `column_${index}`)
  const text = table(textColumns(...names), [names], { width: 40 })
  assert.ok(text.split("\n").every((line) => widthOf(line) <= 40))
})

test("shows control characters instead of sending them", () => {
  const text = table(textColumns("a"), [["one\ntwo\t\r\x1b[31m\x9b"]])
  assert.equal(text.split("\n")[2], "one\\ntwo\\t\\r\\x1b[31m\\x9b")
})

test("draws the heading in bold only with color", () => {
  assert.equal(table(textColumns("a"), [], { color: true }), "\x1b[1ma\x1b[0m\n-\n")
})
