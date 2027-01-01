// The sizes of a real SQLite file. `test/engines/sqlite/native.test.ts` compiles this file and runs it
// again as a native executable: `dbstat` is an option of SQLite, which Node and the library of the
// native build must both have, on every system.
import assert from "node:assert/strict"
import { statSync } from "node:fs"
import { test } from "node:test"
import { fileName, openFile, same, withFile } from "../../../test/helpers/sqlite.ts"
import "../../../test/helpers/whole-runtime.ts"
import type { AdminQuery } from "../../core/index.ts"
import { sqliteAdmin } from "./admin.ts"
import type { SqliteConnection } from "./connection.ts"

/** Each value of `label` fills a page, and `words` keeps its rows in its key. */
const setup = `
  PRAGMA page_size = 4096;
  CREATE TABLE notes (id INTEGER PRIMARY KEY AUTOINCREMENT, label TEXT UNIQUE, size INT);
  CREATE INDEX notes_size ON notes (size);
  CREATE TABLE words (word TEXT PRIMARY KEY) WITHOUT ROWID;
  CREATE VIEW seen AS SELECT * FROM notes;
  INSERT INTO notes (label, size)
    WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n LIMIT 100)
    SELECT i || replace(hex(zeroblob(1500)), '0', 'x'), i FROM n;
  INSERT INTO words VALUES ('one'), ('two');
`

const page = 4096

/** The rows of a query, with a `|` between the values. */
async function linesOf(
  connection: SqliteConnection,
  { sql, missing }: AdminQuery,
): Promise<string[]> {
  assert.ok(sql !== null, missing)
  const { rows } = await connection.execute(sql, [])
  return rows.map((row) => row.map((value) => value ?? "").join("|"))
}

test("dbstat gives the room of each table and of each index", async () => {
  await withFile(setup, async (connection) => {
    const { tables, indexes } = sqliteAdmin.sizes
    const [notes = "", ...others] = await linesOf(connection, tables)
    // Without the view, and without the table that SQLite keeps for AUTOINCREMENT.
    same(others, [`main|words|0.0|${page}|0|${page}`])
    const [schema, name, , data, index, total] = notes.split("|")
    same([schema, name], ["main", "notes"])
    assert.ok(Number(data) >= 50 * page && Number(data) % page === 0, notes)
    assert.equal(Number(data) + Number(index), Number(total))

    const [unique = "", ...smaller] = await linesOf(connection, indexes)
    assert.match(unique, /^main\|sqlite_autoindex_notes_1\|notes\|[\d.]+\|\d+$/)
    same(smaller, [`main|notes_size|notes|0.0|${page}`])
    assert.equal(Number(unique.split("|").at(-1)) + page, Number(index))
  })
})

test("the size of the file is the one on the disk, with what VACUUM gives back", async () => {
  await withFile(setup, async (connection, file) => {
    const sizes = async (reader: SqliteConnection) => {
      const lines = await linesOf(reader, sqliteAdmin.sizes.databases)
      assert.equal(lines.length, 1)
      const [name = "", , total, free] = (lines[0] ?? "").split("|")
      // The folder can be a link, as the temporary one of macOS.
      assert.ok(name.endsWith(fileName), name)
      assert.equal(Number(total), statSync(file).size)
      return Number(free)
    }
    assert.equal(await sizes(connection), 0)
    await connection.query("DELETE FROM notes")
    const free = await sizes(connection)
    assert.ok(free > 50 * page, String(free))

    const reader = await openFile(file, true)
    try {
      assert.equal(await sizes(reader), free)
      same(await linesOf(reader, sqliteAdmin.sizes.tables), [
        `main|notes|0.0|${page}|${2 * page}|${3 * page}`,
        `main|words|0.0|${page}|0|${page}`,
      ])
    } finally {
      await reader.close()
    }
    await connection.query("VACUUM")
    assert.equal(await sizes(connection), 0)
  })
})
