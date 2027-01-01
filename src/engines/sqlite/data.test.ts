// The change queue through the service that the app calls, with the windows of rows that it reads. It
// also runs as a native executable: see test/engines/sqlite/native.test.ts.
import assert from "node:assert/strict"
import { test } from "node:test"
import { errorOf } from "../../../test/helpers/connection.ts"
import { openFile, same, withFile } from "../../../test/helpers/sqlite.ts"
import "../../../test/helpers/whole-runtime.ts"
import type { Change } from "../../core/change.ts"
import { RefusedError } from "../../core/errors.ts"
import { createCatalogService } from "./catalog.ts"
import { createDataService } from "./data.ts"

const catalogs = createCatalogService()
const data = createDataService(catalogs)

const setup = `
  CREATE TABLE logs (line TEXT, size INT);
  INSERT INTO logs WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n LIMIT 1000)
    SELECT 'line', 7 FROM n;
  CREATE VIEW sizes AS SELECT size FROM logs;
`

/** Changes the size of a row that looks like all the others. */
function resize(rowid: string, from: string, to: string): Change {
  return {
    kind: "update",
    id: "u",
    relation: { schema: "main", name: "logs" },
    key: [{ column: "rowid", value: rowid }],
    edits: [{ column: "size", from, to: { kind: "value", value: to } }],
    original: [
      { column: "line", value: "line" },
      { column: "size", value: from },
    ],
  }
}

test("a row of any window is written by its number, and read again", async () => {
  await withFile(setup, async (connection) => {
    const source = await data.open(connection, "SELECT rowid, * FROM main.logs")
    try {
      const { relations, foreignKeys } = await catalogs.snapshot(connection)
      const logs = relations.find(({ name }) => name === "logs")
      same(
        source.fields.map(({ tableOid, columnNumber }) => [tableOid, columnNumber]),
        [
          [logs?.oid, logs?.rowNumber?.number],
          [logs?.oid, 1],
          [logs?.oid, 2],
        ],
      )
      same((await source.fetch(900, 2)).rows[1], ["902", "line", "7"])
      assert.ok((await data.apply(connection, [resize("902", "7", "8")])).ok)
      source.refresh((row) => row)
      same((await source.fetch(900, 2)).rows, [
        ["901", "line", "7"],
        ["902", "line", "8"],
      ])
      // With the catalog that the user reviewed the statements with.
      const catalog = { relations, foreignKeys }
      const again = await data.apply(connection, [resize("902", "7", "9")], { catalog })
      assert.ok(!again.ok)
      same([again.changeId, again.column, again.problem], ["u", "size", "conflict"])
    } finally {
      await source.close()
    }
  })
})

test("the windows and the export of a view have its columns, not those of its table", async () => {
  await withFile(setup, async (connection) => {
    const source = await data.open(connection, "SELECT * FROM sizes")
    try {
      const { relations } = await catalogs.snapshot(connection)
      const view = relations.find(({ name }) => name === "sizes")
      assert.ok(view !== undefined)
      assert.equal(source.fields[0]?.tableOid, view.oid)
      let count = 0
      await source.readAll(async (rows) => {
        count += rows.length
      })
      assert.equal(count, 1000)
    } finally {
      await source.close()
    }
  })
})

test("nothing is written with a read-only profile", async () => {
  await withFile(setup, async (_, file) => {
    const reader = await openFile(file, true)
    try {
      const error = await errorOf(data.apply(reader, [resize("1", "7", "8")]))
      assert.ok(error instanceof RefusedError)
      assert.equal(error.message, "This profile is read-only. Nothing was written.")
    } finally {
      await reader.close()
    }
  })
})
