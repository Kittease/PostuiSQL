// A Node whose `node:sqlite` cannot limit the attached files, so that VACUUM INTO would write one:
// nothing is opened read-only there. The executable has its own SQLite, so this is about Node alone.
import assert from "node:assert/strict"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { after, before, test } from "node:test"
import { RefusedError } from "../../../src/core/errors.ts"
import { errorOf } from "../../helpers/connection.ts"
import { newFile, openFile, withFolder } from "../../helpers/sqlite.ts"

const options = process.env.NODE_OPTIONS
const older = new URL("../../helpers/sqlite-without-limits.ts", import.meta.url).href

// The process that owns the file is started with the environment of this one.
before(() => {
  process.env.NODE_OPTIONS = `${options ?? ""} --import=${older}`
})
after(() => {
  if (options === undefined) {
    delete process.env.NODE_OPTIONS
  } else {
    process.env.NODE_OPTIONS = options
  }
})

const sentence = `Node ${process.versions.node} cannot keep a SQLite file read-only: a statement could still write another file. Install Node 26, or the latest version of Node 24 (24.15 at least), then try again.`

async function checkRefused(running: Promise<unknown>): Promise<void> {
  const error = await errorOf(running)
  assert.ok(error instanceof RefusedError, String(error))
  assert.equal(error.message, sentence)
}

test("a read-only profile is refused, and says which version to install", async () => {
  await withFolder(async (folder) => {
    await checkRefused(openFile(newFile(folder), true))
  })
})

test("so is what only reads on a file that can be written, as a report or a query does", async () => {
  await withFolder(async (folder) => {
    const connection = await openFile(newFile(folder))
    try {
      const copy = join(folder, "copy.db")
      for (const sql of ["SELECT 1", `VACUUM INTO '${copy}'`]) {
        const reading = connection.transaction((transaction) => transaction.query(sql), {
          readOnly: true,
        })
        await checkRefused(reading)
      }
      assert.equal(existsSync(copy), false)
      // What does not promise to only read still works.
      await connection.query("CREATE TABLE t (a); INSERT INTO t VALUES (1)")
      assert.equal(connection.transactionState, "idle")
    } finally {
      await connection.close()
    }
  })
})
