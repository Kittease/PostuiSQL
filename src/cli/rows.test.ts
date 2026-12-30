import assert from "node:assert/strict"
import { test } from "node:test"
import { csvWriter } from "../io/csv.ts"
import { jsonWriter } from "../io/json.ts"
import { type Column, type Row, writeAll } from "../io/rows.ts"
import { type Format, printRows } from "./rows.ts"
import { tableWriter } from "./table.ts"

const columns: Column[] = [
  { name: "n", typeOid: 23 },
  { name: "text", typeOid: 25 },
]

async function print(format: Format, rows: Row[]) {
  const blocks: string[] = []
  let busy = false
  const printer = printRows(columns, {
    format,
    write: async (text) => {
      assert.equal(busy, false, "a write started before the previous one ended")
      busy = true
      blocks.push(text)
      await new Promise((resolve) => setImmediate(resolve))
      busy = false
    },
  })
  for (const row of rows) {
    await printer.row(row)
  }
  await printer.end()
  return blocks
}

test("prints JSON and CSV with the shared writers, and tables with ours", async () => {
  const rows = [
    ["1", 'say "hi"'],
    [null, ""],
  ]
  assert.deepEqual(await print("json", rows), [writeAll(jsonWriter(columns), rows)])
  assert.deepEqual(await print("csv", rows), [writeAll(csvWriter(columns), rows)])
  assert.deepEqual(await print("table", rows), [writeAll(tableWriter(columns), rows)])
})

test("prints a valid result without rows", async () => {
  assert.deepEqual(await print("json", []), ["[]\n"])
  assert.deepEqual(await print("csv", []), ["n,text\n"])
})

for (const format of ["table", "json", "csv"] as const) {
  test(`${format}: writes a large result in blocks and waits for each`, async () => {
    const rows = Array.from({ length: 20_000 }, (_, n) => [String(n), "some text"])
    const blocks = await print(format, rows)
    assert.ok(blocks.length > 4)
    assert.ok(blocks.every((block) => block.length < 100_000))
  })
}
