import assert from "node:assert/strict"
import { describe, test } from "node:test"
import type { Line } from "../detail/lines.ts"
import { firstLines } from "./script.ts"
import { ScriptLines } from "./testing.ts"

function read(statements: readonly string[]): Line[] {
  const reader = new ScriptLines(statements)
  const lines: Line[] = []
  for (let line = reader.next(); line !== null; line = reader.next()) {
    lines.push(line)
  }
  assert.equal(reader.next(), null)
  return lines
}

const textOf = ({ spans }: Line) => spans.map(({ text }) => text).join("")

const update = "UPDATE public.notes\nSET text = 'one\n\ntwo'\nWHERE id = 42;"

describe("the SQL of a review", () => {
  test("is whole, with an empty line between two statements", () => {
    const lines = read(["BEGIN;", update, "COMMIT;"])
    assert.equal(lines.map(textOf).join("\n"), `BEGIN;\n\n${update}\n\nCOMMIT;`)
  })

  test("has the first line of each statement where it says", () => {
    const statements = ["BEGIN;", update, update, "COMMIT;"]
    const lines = read(statements).map(textOf)
    assert.deepEqual(
      firstLines(statements).map((line) => lines[line]),
      ["BEGIN;", "UPDATE public.notes", "UPDATE public.notes", "COMMIT;"],
    )
  })

  test("has colours, on every line of a literal", () => {
    const tones = read([update]).map(({ spans }) => spans.map(({ tone }) => tone))
    assert.deepEqual(tones, [
      ["word", "plain"],
      ["word", "plain", "string"],
      [],
      ["string"],
      ["word", "plain", "number", "plain"],
    ])
  })

  test("shows control characters, which could hide a part of it", () => {
    const lines = read(["SELECT 'a\tb\r\n\u202ec'"]).map(textOf)
    assert.equal(lines.length, 2)
    assert.doesNotMatch(lines.join(""), /[\p{Cc}\u202e]/u)
    assert.match(lines.join(""), /a\\tb\\r/)
  })
})
