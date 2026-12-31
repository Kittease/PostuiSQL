import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { csvWriter } from "../engines/postgresql/exports.ts"
import { CsvError, CsvParser, type CsvParserOptions } from "./csv.ts"
import { type Row, writeAll } from "./rows.ts"

const columns = ["id", "full name", 'the "note"'].map((name) => ({ name, typeOid: 25 }))
const header = columns.map((column) => column.name)

const awkward: Row[] = [
  ["1", "Zoë Müller", 'said "hi", then left'],
  ["2", "", null],
  [null, null, null],
  ["3", "two\nlines", "three\r\nmore\rlines\n"],
  ["4", "日本語 🐘", '"'],
  ["5", " spaces ", "a;b\tc"],
  ["6", "\\.", "\uFEFFmark"],
]

function parse(text: string, options?: CsvParserOptions): Row[] {
  const parser = new CsvParser(options)
  return [...parser.push(text), ...parser.end()]
}

describe("csvWriter", () => {
  test("quotes only what needs it, and tells NULL from an empty string", () => {
    const text = writeAll(csvWriter(columns), awkward.slice(0, 3))
    assert.equal(
      text,
      'id,full name,"the ""note"""\n1,Zoë Müller,"said ""hi"", then left"\n2,"",\n,,\n',
    )
  })

  test("takes a delimiter, a line ending, a byte order mark and no header", () => {
    const row = ["a,b", "c\td", null]
    assert.equal(
      writeAll(csvWriter(columns, { delimiter: "\t", header: false }), [row]),
      'a,b\t"c\td"\t\n',
    )
    assert.equal(
      writeAll(csvWriter(columns.slice(0, 1), { lineEnding: "\r\n", bom: true }), [["1"]]),
      "\uFEFFid\r\n1\r\n",
    )
  })

  test("refuses a delimiter that cannot work", () => {
    for (const delimiter of ["", "::", '"', "\n"]) {
      assert.throws(() => csvWriter(columns, { delimiter }), /must be one character/)
      assert.throws(() => new CsvParser({ delimiter }), /must be one character/)
    }
  })
})

describe("round trip", () => {
  for (const options of [
    {},
    { delimiter: ";" },
    { delimiter: "\t", lineEnding: "\r\n", bom: true },
  ] as const) {
    test(`with ${JSON.stringify(options)}, wherever the chunks are cut`, () => {
      const text = writeAll(csvWriter(columns, options), awkward)
      const expected = [header, ...awkward]
      assert.deepEqual(parse(text, options), expected)
      for (let cut = 0; cut <= text.length; cut++) {
        const parser = new CsvParser(options)
        const rows = [
          ...parser.push(text.slice(0, cut)),
          ...parser.push(text.slice(cut)),
          ...parser.end(),
        ]
        assert.deepEqual(rows, expected, `cut at ${cut}`)
      }
      const parser = new CsvParser(options)
      const rows = text.split("").flatMap((char) => parser.push(char))
      assert.deepEqual([...rows, ...parser.end()], expected)
    })
  }

  test("of a single column keeps its NULLs", () => {
    const rows = [["a"], [null], [""], [null]]
    assert.deepEqual(parse(writeAll(csvWriter(columns.slice(0, 1)), rows)), [["id"], ...rows])
  })
})

describe("CsvParser", () => {
  test("returns each row as soon as it is complete", () => {
    const parser = new CsvParser()
    assert.deepEqual(parser.push('a,b\n1,"two '), [["a", "b"]])
    assert.deepEqual(parser.push('\nlines"'), [])
    assert.deepEqual(parser.push("\n2"), [["1", "two \nlines"]])
    assert.deepEqual(parser.end(), [["2"]])
  })

  test("accepts every line ending, with or without one at the end", () => {
    const rows = [
      ["a", "b"],
      ["1", null],
    ]
    for (const text of ["a,b\n1,\n", "a,b\r\n1,\r\n", "a,b\r1,\r", "a,b\n1,"]) {
      assert.deepEqual(parse(text), rows)
    }
  })

  test("skips blank lines between rows of several columns", () => {
    assert.deepEqual(parse("\na,b\n\n1,2\r\n\r\n"), [
      ["a", "b"],
      ["1", "2"],
    ])
  })

  test("reads empty text as no row", () => {
    for (const text of ["", "\uFEFF", "\n"]) {
      assert.deepEqual(parse(text), [])
    }
  })

  test("keeps rows of different lengths and a quote inside a bare value", () => {
    assert.deepEqual(parse('a\n5" pipe,2,3\n'), [["a"], ['5" pipe', "2", "3"]])
  })

  test("reports text after a closing quote with its line", () => {
    assert.throws(
      () => parse('a,b\n"x\ny","z"w\n'),
      (error) =>
        error instanceof CsvError &&
        error.line === 3 &&
        /^Line 3 .* text after a closing quote/.test(error.message),
    )
  })

  test("reports the line of a quote that is never closed", () => {
    assert.throws(
      () => parse('a\r\n1\r\n"open\nmore\n'),
      (error) =>
        error instanceof CsvError && error.line === 3 && /never closed/.test(error.message),
    )
  })
})
