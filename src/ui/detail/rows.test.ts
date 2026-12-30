import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { widthOf } from "tui"
import { HexRows } from "./hex.ts"
import { JsonLines } from "./json.ts"
import { type Line, type LineReader, TextLines } from "./lines.ts"
import { type ValueRows, WrappedRows } from "./rows.ts"

/** Every row as text, with its indentation. */
function textOf(rows: ValueRows): string[] {
  rows.layOut(Number.POSITIVE_INFINITY)
  assert.equal(rows.complete, true)
  return Array.from({ length: rows.count }, (_, index) => {
    const row = rows.at(index)
    assert.ok(row)
    return " ".repeat(row.indent) + row.spans.map(({ text }) => text).join("")
  })
}

const wrapped = (text: string, width: number) => textOf(new WrappedRows(new TextLines(text), width))

describe("wrapped text", () => {
  for (const [name, text, width, expected] of [
    ["fits", "one two", 7, ["one two"]],
    ["ends rows after words", "one two three", 8, ["one two ", "three"]],
    ["does not start a row with the space that ended one", "one two", 3, ["one ", "two"]],
    ["cuts a word longer than a row", "abcdefgh ij", 3, ["abc", "def", "gh ", "ij"]],
    ["keeps the spaces at the start", "    abcdef", 6, ["    ab", "cdef"]],
    ["keeps empty lines", "a\n\nb", 5, ["a", "", "b"]],
    ["counts wide characters as two columns", "漢字漢字", 5, ["漢字", "漢字"]],
    ["keeps marks with their letter", "abe\u0301cd", 3, ["abe\u0301", "cd"]],
    ["shows a character wider than the row", "漢a", 1, ["漢", "a"]],
    ["works without any width", "ab", 0, ["a", "b"]],
  ] as const) {
    test(name, () => assert.deepEqual(wrapped(text, width), expected))
  }

  test("does not cut a word that starts in another colour, when the next row can have it", () => {
    const spans = ["id ", "NOT", " ", "NULL", " now", "()", " abcdefghij"].map((text) => ({
      text,
      tone: "plain" as const,
    }))
    const at = (width: number) => {
      let line: Line | null = { indent: 0, hanging: 0, spans }
      const next = () => {
        const given = line
        line = null
        return given
      }
      return textOf(new WrappedRows({ next }, width))
    }
    assert.deepEqual(at(9), ["id NOT ", "NULL ", "now() abc", "defghij"])
    assert.deepEqual(at(10), ["id NOT ", "NULL now() ", "abcdefghij"])
    assert.deepEqual(at(3), ["id ", "NOT ", "NUL", "L ", "now", "() ", "abc", "def", "ghi", "j"])
    for (let width = 1; width < 40; width++) {
      assert.equal(at(width).join(""), "id NOT NULL now() abcdefghij")
    }
  })

  test("loses nothing, and no row is too wide, at any width", () => {
    const text =
      "Lorem 漢字ipsum  dolor🎉 sit e\u0301e\u0301 amet,\tconsectetur-adipiscing 👩‍👩‍👧 elit "
    for (let width = 2; width < 90; width++) {
      const rows = wrapped(text, width)
      assert.equal(rows.join(""), text.replace("\t", "    "))
      for (const row of rows) {
        assert.ok(widthOf(row.replace(/ $/, "")) <= width, `${width}: ${row}`)
      }
    }
  })
})

describe("wrapped JSON", () => {
  test("goes on one level deeper", () => {
    const reader = new JsonLines('{"a":"one two three","b":1}')
    assert.deepEqual(textOf(new WrappedRows(reader, 13)), [
      "{",
      '  "a": "one ',
      "    two ",
      '    three",',
      '  "b": 1',
      "}",
    ])
  })

  test("leaves half of the width to the text at any depth", () => {
    const rows = textOf(new WrappedRows(new JsonLines(`${"[".repeat(50)}123456789`), 10))
    assert.deepEqual(rows.slice(-3), ["     [", "     12345", "     6789"])
  })
})

test("rows are laid out as far as they are asked for", () => {
  let read = 0
  const reader: LineReader = {
    next: (): Line => {
      read++
      return { indent: 0, hanging: 0, spans: [{ text: "a b", tone: "plain" }] }
    },
  }
  const rows = new WrappedRows(reader, 1)
  rows.layOut(20)
  assert.deepEqual([rows.count, rows.complete], [20, false])
  assert.ok(read <= 11, `${read} lines were read`)
  assert.equal(rows.at(20), undefined)
  assert.equal(rows.at(-1), undefined)
})

test("a place is found again at another width", () => {
  const text = Array.from({ length: 50 }, (_, line) => `${line} ${"word ".repeat(line)}`).join("\n")
  const narrow = new WrappedRows(new TextLines(text), 20)
  narrow.layOut(Number.POSITIVE_INFINITY)
  for (let index = 0; index < narrow.count; index += 7) {
    const place = narrow.at(index)?.place
    assert.ok(place)
    assert.equal(narrow.rowOf(place), index)
    const wide = new WrappedRows(new TextLines(text), 60)
    const found = wide.at(wide.rowOf(place))
    assert.ok(found)
    const next = wide.at(wide.rowOf(place) + 1)?.place
    assert.equal(found.place.line, place.line)
    assert.ok(found.place.start <= place.start)
    assert.ok(next === undefined || next.line > place.line || next.start > place.start)
  }
})

describe("binary data", () => {
  const hello = "\\x48656c6c6f20776f726c64210a00ff7f20"

  test("has the offset, the bytes and the characters", () => {
    assert.deepEqual(textOf(new HexRows(hello, 74)), [
      "0000  48 65 6c 6c 6f 20 77 6f 72 6c 64 21 0a 00 ff 7f  Hello world!....",
      `0010  20${" ".repeat(47)} `,
    ])
  })

  for (const [width, bytes] of [
    [71, 16],
    [70, 8],
    [39, 8],
    [38, 4],
    [5, 4],
  ] as const) {
    test(`shows ${bytes} bytes for each row in ${width} columns`, () => {
      const rows = new HexRows(hello, width)
      assert.equal(rows.count, Math.ceil(17 / bytes))
      assert.equal(rows.at(1)?.place.start, bytes)
      assert.equal(rows.rowOf({ line: 0, start: bytes + 1 }), 1)
    })
  }

  test("has offsets as long as the last one", () => {
    const rows = new HexRows(`\\x${"00".repeat(65_537)}`, 74)
    assert.equal(rows.at(0)?.spans[0]?.text, "000000  ")
    assert.equal(rows.at(rows.count - 1)?.spans[0]?.text, "010000  ")
    assert.equal(rows.at(rows.count), undefined)
  })
})
