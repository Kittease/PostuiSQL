import assert from "node:assert/strict"
import { test } from "node:test"
import { newFile, numbersTo, same, withFolder } from "../../../test/helpers/sqlite.ts"
import { DatabaseFile, maxAnswerRows, textOf } from "./database-file.ts"

const options = { from: 0, only: true, inside: false, reading: false }

test("no answer holds more than 5,000 rows, nor much more text than a million characters", async () => {
  assert.equal(maxAnswerRows, 5000)
  await withFolder(async (folder) => {
    const file = new DatabaseFile({ file: newFile(folder), readOnly: false, lockTimeoutMs: 100 })
    const sizesOf = (sql: string) => {
      file.run(sql, [], options)
      const sizes: number[] = []
      for (;;) {
        const { rows, more } = file.nextRows()
        sizes.push(rows.length)
        if (!more) {
          return sizes
        }
      }
    }
    try {
      assert.deepEqual(sizesOf(numbersTo(12_000)), [5000, 5000, 2000])
      assert.deepEqual(sizesOf(numbersTo(5000)), [5000])
      assert.deepEqual(sizesOf("SELECT 1 WHERE 0"), [0])
      const wide = `SELECT hex(zeroblob(300000)) FROM (${numbersTo(5)})`
      assert.deepEqual(sizesOf(wide), [2, 2, 1])
    } finally {
      file.close()
    }
  })
})

test("a list gives its rows in answers of the same size", async () => {
  await withFolder(async (folder) => {
    const file = new DatabaseFile({ file: newFile(folder), readOnly: false, lockTimeoutMs: 100 })
    try {
      const statement = { sql: numbersTo(4000), params: [], expectedRows: null }
      const { shapes, outcomes } = file.runList([statement, statement])
      assert.deepEqual([shapes.length, outcomes.length], [1, 2])
      assert.deepEqual([file.nextRows().rows.length, file.nextRows().rows.length], [5000, 3000])
    } finally {
      file.close()
    }
  })
})

test("a real number keeps its decimals, so that it is not read as an integer", () => {
  const values: readonly unknown[] = [3, -0.5, 1e21, 3n]
  same(
    values.map((value) => textOf(value)),
    ["3.0", "-0.5", "1e+21", "3"],
  )
})
