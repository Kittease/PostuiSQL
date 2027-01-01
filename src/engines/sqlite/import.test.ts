// Imports in a real SQLite file. `test/engines/sqlite/native.test.ts` compiles this file and runs it
// again as a native executable.
import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { errorOf } from "../../../test/helpers/connection.ts"
import { openFile, same, withFile } from "../../../test/helpers/sqlite.ts"
import "../../../test/helpers/whole-runtime.ts"
import type { Column } from "../../core/catalog.ts"
import { isCancelled, RefusedError, ServerError } from "../../core/errors.ts"
import type { ImportFailure, ImportOptions, ImportResult } from "../../core/import.ts"
import type { Row } from "../../core/result.ts"
import { createCatalogService } from "./catalog.ts"
import type { SqliteConnection } from "./connection.ts"
import { createDataService } from "./data.ts"
import { runningOwners } from "./owner-process.ts"

const data = createDataService(createCatalogService())

/** Imports rows in some columns of a table of `main`. */
async function importInto(
  connection: SqliteConnection,
  table: string,
  names: readonly string[],
  rows: readonly Row[],
  options: ImportOptions = {},
): Promise<ImportResult> {
  const snapshot = await createCatalogService().refresh(connection)
  const relation = snapshot.relations.find((one) => one.schema === "main" && one.name === table)
  assert.ok(relation !== undefined)
  const columns: Column[] = []
  for (const name of names) {
    const column = relation.columns.find((one) => one.name === name)
    assert.ok(column !== undefined, name)
    columns.push(column)
  }
  return data.importRows(connection, { relation, columns, rows }, options)
}

function failureOf(result: ImportResult): ImportFailure {
  if (result.ok) {
    throw new Error("The rows were imported.")
  }
  return result
}

/** What a failure says, in one line. */
function told(result: ImportResult): string {
  const { firstRow, lastRow, column, message } = failureOf(result)
  return `${firstRow}-${lastRow} ${column ?? "no column"}: ${message}`
}

async function rowsOf(connection: SqliteConnection, sql: string): Promise<readonly Row[]> {
  return (await connection.execute(sql, [])).rows
}

describe("an import", () => {
  test("gives each value the class of its column", async () => {
    await withFile(
      'CREATE TABLE "my ""items" (id INTEGER PRIMARY KEY, name TEXT, price REAL, data BLOB, "any one")',
      async (connection) => {
        const result = await importInto(
          connection,
          'my "items',
          ["id", "name", "price", "any one"],
          [
            ["1", "007", "12.50", "x'); DROP TABLE t; --"],
            ["9007199254740993", "", "3", null],
          ],
        )
        assert.ok(result.ok)
        assert.equal(result.count, 2)
        same(
          await rowsOf(
            connection,
            'SELECT CAST(id AS TEXT), typeof(id), name, typeof(name), CAST(price AS TEXT), typeof(price), typeof("any one") FROM "my ""items" ORDER BY id',
          ),
          [
            ["1", "integer", "007", "text", "12.5", "real", "text"],
            ["9007199254740993", "integer", "", "text", "3.0", "real", "null"],
          ],
        )
      },
    )
  })

  test("refuses a value that its column would keep as a text", async () => {
    await withFile(
      "CREATE TABLE t (id INTEGER PRIMARY KEY, price REAL NOT NULL)",
      async (connection) => {
        const wrong = await importInto(
          connection,
          "t",
          ["id", "price"],
          [
            ["1", "2.5"],
            ["2", "12,5"],
          ],
        )
        same([failureOf(wrong).firstRow, failureOf(wrong).lastRow], [2, 2])
        assert.equal(failureOf(wrong).column, "price")
        const empty = await importInto(connection, "t", ["id", "price"], [["1", null]])
        assert.match(told(empty), /^1-1 price: It is empty, which means NULL, and it needs a value/)
        same(await rowsOf(connection, "SELECT count(*) FROM t"), [["0"]])
        assert.equal(connection.transactionState, "idle")
      },
    )
  })

  test("names the row that SQLite refuses, and keeps none", async () => {
    await withFile(
      `CREATE TABLE owners (id INTEGER PRIMARY KEY);
       CREATE TABLE t (id INTEGER PRIMARY KEY, a INTEGER, b INTEGER CHECK (b < 100),
         owner INTEGER REFERENCES owners (id) DEFERRABLE INITIALLY DEFERRED, UNIQUE (a, b))`,
      async (connection) => {
        const many: Row[] = []
        for (let id = 1; id <= 2500; id++) {
          many.push([String(id), String(id), "1"])
        }
        const twice: Row[] = many.map((row, index) => (index === 2344 ? ["9999", "7", "1"] : row))
        same(
          told(await importInto(connection, "t", ["id", "a", "b"], twice)).slice(0, 15),
          ["2345-2345 a, b:"].join(""),
        )
        const checked = await importInto(
          connection,
          "t",
          ["id", "b"],
          [
            ["1", "5"],
            ["2", "500"],
          ],
        )
        assert.match(told(checked), /^2-2 .*CHECK constraint failed/)
        // It is only checked at the end, for all the rows.
        await connection.query("PRAGMA foreign_keys = ON")
        const orphans = await importInto(
          connection,
          "t",
          ["id", "owner"],
          [
            ["1", "5"],
            ["2", "6"],
          ],
        )
        assert.match(told(orphans), /^1-2 no column: FOREIGN KEY constraint failed/)
        same(await rowsOf(connection, "SELECT count(*) FROM t"), [["0"]])
        assert.equal(connection.transactionState, "idle")
        const right = await importInto(connection, "t", ["id", "a", "b"], many)
        assert.ok(right.ok)
        assert.equal(right.count, 2500)
      },
    )
  })

  test("tells how far it is, and writes nothing once cancelled", async () => {
    await withFile(
      "CREATE TABLE t (id INTEGER PRIMARY KEY); CREATE TEMP TABLE mine AS SELECT 7 AS n",
      async (connection) => {
        const rows: Row[] = []
        for (let id = 1; id <= 3500; id++) {
          rows.push([String(id)])
        }
        const before = runningOwners()
        const abort = new AbortController()
        const cancelled = await errorOf(
          importInto(connection, "t", ["id"], rows, {
            signal: abort.signal,
            onProgress: (progress) => {
              if (progress.rows === 2000) {
                abort.abort()
              }
            },
          }),
        )
        assert.ok(isCancelled(cancelled), String(cancelled))
        same(await rowsOf(connection, "SELECT count(*) FROM t"), [["0"]])
        // The session goes on, with what it holds.
        same(runningOwners(), before)
        same(await rowsOf(connection, "SELECT n FROM mine"), [["7"]])

        const seen: string[] = []
        await importInto(connection, "t", ["id"], rows, {
          onProgress: (progress) => seen.push(`${progress.phase} ${progress.rows}`),
        })
        same(seen, ["writing 1000", "writing 2000", "writing 3000", "writing 3500"])
      },
    )
  })

  test("is refused where nothing can be written", async () => {
    await withFile("CREATE TABLE t (id INTEGER PRIMARY KEY)", async (connection, file) => {
      const none = await errorOf(importInto(connection, "t", [], [["1"]]))
      assert.match(String(none), /No column of the table would receive a value/)
      const reader = await openFile(file, true)
      try {
        const readOnly = await errorOf(importInto(reader, "t", ["id"], [["1"]]))
        assert.match(String(readOnly), /This profile is read-only\. Nothing was imported\./)
      } finally {
        await reader.close()
      }

      await connection.query("BEGIN; INSERT INTO t VALUES (50)")
      const nested = await errorOf(importInto(connection, "t", ["id"], [["1"]]))
      assert.ok(nested instanceof RefusedError, String(nested))
      await connection.query("COMMIT")

      // Another program is writing: that is not about the rows.
      const other = await openFile(file)
      try {
        await other.query("BEGIN IMMEDIATE")
        const locked = await errorOf(importInto(connection, "t", ["id"], [["1"]]))
        assert.ok(locked instanceof ServerError, String(locked))
        await other.query("ROLLBACK")
      } finally {
        await other.close()
      }
      same(await rowsOf(connection, "SELECT id FROM t"), [["50"]])
    })
  })
})
