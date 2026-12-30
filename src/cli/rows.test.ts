import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { widthOf } from "tui"
import { createRowWriter, type OutputValue, type RowOptions } from "./rows.ts"

async function print(
  columns: string[],
  rows: OutputValue[][],
  options: Omit<RowOptions, "write">,
): Promise<string> {
  let text = ""
  const writer = createRowWriter(columns, {
    ...options,
    write: async (part) => {
      text += part
    },
  })
  for (const row of rows) {
    await writer.row(row)
  }
  await writer.end()
  return text
}

describe("json", () => {
  test("prints an array with one object per row and the keys in column order", async () => {
    assert.equal(await print(["n"], [[1]], { format: "json" }), '[{"n":1}]\n')
    assert.equal(
      await print(
        ["b", "1"],
        [
          ["x", null],
          [true, { c: [1] }],
        ],
        { format: "json" },
      ),
      '[{"b":"x","1":null},\n{"b":true,"1":{"c":[1]}}]\n',
    )
  })

  test("prints an empty array without rows", async () => {
    assert.equal(await print(["n"], [], { format: "json" }), "[]\n")
  })

  test("stays valid with repeated columns, NaN and control characters", async () => {
    const text = await print(["a", "a", "a_2", "a"], [[1, 2, Number.NaN, '"\n\x1b']], {
      format: "json",
    })
    assert.deepEqual(JSON.parse(text), [{ a: 1, a_3: 2, a_2: "NaN", a_4: '"\n\x1b' }])
  })
})

describe("csv", () => {
  test("quotes only what needs it and tells NULL from empty text", async () => {
    const rows: OutputValue[][] = [
      ["plain", null, ""],
      ['say "hi"', "a,b", "two\nlines"],
      [1.5, false, { a: 1 }],
    ]
    assert.equal(
      await print(["x", "y,z", "w"], rows, { format: "csv" }),
      'x,"y,z",w\nplain,,""\n"say ""hi""","a,b","two\nlines"\n1.5,false,"{""a"":1}"\n',
    )
  })

  test("prints the heading without rows", async () => {
    assert.equal(await print(["a", "b"], [], { format: "csv" }), "a,b\n")
  })
})

describe("table", () => {
  test("aligns columns by display width, numbers to the right", async () => {
    const rows = [
      [1, "漢字", "x"],
      [1000, "a", null],
    ]
    assert.equal(
      await print(["id", "name", "note"], rows, { format: "table" }),
      ["  id  name  note", "----  ----  ----", "   1  漢字  x", "1000  a     NULL", ""].join("\n"),
    )
  })

  test("prints the heading without rows", async () => {
    assert.equal(await print(["id"], [], { format: "table" }), "id\n--\n")
  })

  test("never cuts a value without a terminal width", async () => {
    const long = "x".repeat(5000)
    assert.ok((await print(["a", "b"], [[long, long]], { format: "table" })).includes(long))
  })

  test("fits every line in the terminal width, narrowing the widest columns first", async () => {
    const rows = [
      [1, "short", "漢字".repeat(50)],
      [2, "other", "x".repeat(200)],
    ]
    const text = await print(["id", "name", "note"], rows, { format: "table", width: 40 })
    const lines = text.trimEnd().split("\n")
    assert.ok(lines.every((line) => widthOf(line) <= 40))
    assert.match(lines[2] ?? "", /^ 1 {2}short {2}漢字.*…$/)
    assert.equal(widthOf(lines[3] ?? ""), 40)
  })

  test("cuts the line when there are too many columns for the terminal", async () => {
    const columns = Array.from({ length: 30 }, (_, index) => `column_${index}`)
    const text = await print(columns, [columns], { format: "table", width: 40 })
    assert.ok(text.split("\n").every((line) => widthOf(line) <= 40))
  })

  test("shows control characters instead of sending them", async () => {
    const text = await print(["a"], [["one\ntwo\t\r\x1b[31m\x9b"]], { format: "table" })
    assert.equal(text.split("\n")[2], "one\\ntwo\\t\\r\\x1b[31m\\x9b")
  })

  test("draws the heading in bold only with color", async () => {
    assert.equal(await print(["a"], [], { format: "table", color: true }), "\x1b[1ma\x1b[0m\n-\n")
  })
})

for (const format of ["table", "json", "csv"] as const) {
  test(`${format}: writes a large result in blocks and waits for each`, async () => {
    let writes = 0
    let largest = 0
    let busy = false
    const writer = createRowWriter(["n", "text"], {
      format,
      write: async (text) => {
        assert.equal(busy, false)
        busy = true
        writes++
        largest = Math.max(largest, text.length)
        await new Promise((resolve) => setImmediate(resolve))
        busy = false
      },
    })
    for (let n = 0; n < 20_000; n++) {
      await writer.row([n, "some text"])
    }
    await writer.end()
    assert.ok(writes > 4)
    assert.ok(largest < 100_000)
  })
}
