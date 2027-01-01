import assert from "node:assert/strict"
import { readdirSync, statSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { newFile, numbersTo, withFolder } from "../../../test/helpers/sqlite.ts"
import { DatabaseFile, maxAnswerRows, urlOf } from "./database-file.ts"

const options = {
  from: 0,
  only: true,
  inside: false,
  reading: false,
  window: null,
  stored: false,
}

test("the URL of a file leads to it, whatever its name", async () => {
  const names = ["a b.db", "é 漢 🐬.db", "50%.db", "%41.db", "a#1.db", "a&b=c+d;e.db"]
  // Every sign of ASCII that Windows takes in a name, then all those that it refuses.
  names.push("a !#$%&'()+,-.;=@[]^_`{}~.db")
  const others =
    process.platform === "win32" ? [] : ["a?mode=memory.db", "a\\b.db", 'a"*:<>?\\|.db', "a\n\t.db"]
  await withFolder(async (folder) => {
    for (const name of [...names, ...others]) {
      const path = join(folder, name)
      writeFileSync(path, "")
      const file = new DatabaseFile({ file: path, readOnly: false, lockTimeoutMs: 100 })
      try {
        file.run("CREATE TABLE here (id INTEGER)", [], options)
      } finally {
        file.close()
      }
      assert.ok(statSync(path).size > 0, name)
    }
    assert.deepEqual(readdirSync(folder).sort(), [...names, ...others].sort())
  })
})

test("the URL of a file is the one of Node, but for what SQLite reads as it is", () => {
  const paths: [path: string, platform: NodeJS.Platform][] = [
    ["/tmp/my notes é #1 50%?.db", "linux"],
    ["/tmp/a\\b.db", "darwin"],
    ["C:\\Users\\Zoë\\notes #1.db", "win32"],
  ]
  for (const [path, platform] of paths) {
    const windows = platform === "win32"
    const url = urlOf(path, true, platform)
    assert.equal(new URL(url).search, "?mode=ro")
    assert.equal(fileURLToPath(url.replaceAll("\\", "%5c"), { windows }), path)
  }
  assert.equal(urlOf("C:\\notes.db", false, "win32"), "file:///C:/notes.db?mode=rw")
})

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
