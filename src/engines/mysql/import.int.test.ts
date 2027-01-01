// Imports in tables of two versions of MySQL and two of MariaDB.
import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { type Subject, withSubject } from "../../../test/engines/mysql/subject.ts"
import { errorOf, readValue, same } from "../../../test/helpers/connection.ts"
import { onEach, useLoginServers } from "../../../test/helpers/login-servers.ts"
import {
  type Column,
  type DataService,
  type ImportFailure,
  type ImportOptions,
  type ImportProgress,
  type ImportResult,
  isCancelled,
  RefusedError,
  type Row,
} from "../../core/index.ts"
import { createDataService as createMariadbData } from "../mariadb/data.ts"
import { createDataService as createMysqlData } from "./data.ts"

function dataOf({ server, catalog }: Subject): DataService {
  return server.version.isMariaDb ? createMariadbData(catalog) : createMysqlData(catalog)
}

/** Imports rows in some columns of a table of `shop`. */
async function importInto(
  subject: Subject,
  table: string,
  names: readonly string[],
  rows: readonly Row[],
  options: ImportOptions = {},
): Promise<ImportResult> {
  const { relations } = await subject.catalog.refresh(subject.connection)
  const relation = relations.find((one) => one.schema === "shop" && one.name === table)
  assert.ok(relation !== undefined)
  const columns: Column[] = []
  for (const name of names) {
    const column = relation.columns.find((one) => one.name === name)
    assert.ok(column !== undefined, name)
    columns.push(column)
  }
  return dataOf(subject).importRows(subject.connection, { relation, columns, rows }, options)
}

function failureOf(result: ImportResult): ImportFailure {
  if (result.ok) {
    throw new Error("The rows were imported.")
  }
  return result
}

/** What a failure says, in one line. */
function told(result: ImportResult): string {
  const { firstRow, lastRow, column, message, written } = failureOf(result)
  return `${firstRow}-${lastRow} ${column ?? "no column"}, ${written ?? "none"} written: ${message}`
}

function numbered(count: number, width: (id: string) => Row): Row[] {
  return Array.from({ length: count }, (_, index) => width(String(index + 1)))
}

describe("an import", () => {
  const servers = useLoginServers((server) => {
    server.run("CREATE DATABASE shop")
  })

  const onServers = (use: (subject: Subject) => Promise<void>, readOnly = false): Promise<void> =>
    onEach(servers, (server) => withSubject(server, use, readOnly))

  test("writes each value as its column takes it", async () => {
    await onServers(async (subject) => {
      const { connection } = subject
      await connection.query(`CREATE TABLE \`odd "one\` (
        id BIGINT UNSIGNED PRIMARY KEY, name VARCHAR(30), yes BOOLEAN, data VARBINARY(10),
        flags BIT(4), price FLOAT, doc JSON, \`the day\` DATE)`)
      const names = ["id", "name", "yes", "data", "flags", "price", "doc", "the day"]
      const rows: Row[] = [
        [
          ...["18446744073709551615", "x'); DROP TABLE t; --", "true", "\\x00ff", "0101"],
          ...["16777215", '{"a": "é"}', "2026-02-28"],
        ],
        ["2", "", null, null, null, null, null, null],
      ]
      same(await importInto(subject, 'odd "one', names, rows), { ok: true, count: 2 })
      const read = await connection.execute('SELECT * FROM `odd "one` ORDER BY id DESC', [])
      same(read.rows, [
        [
          ...["18446744073709551615", "x'); DROP TABLE t; --", "t", "\\x00ff", "0101"],
          ...["16777215", '{"a": "é"}', "2026-02-28"],
        ],
        ["2", "", null, null, null, null, null, null],
      ])
    })
  })

  test("refuses a wrong value before anything is sent", async () => {
    await onServers(async (subject) => {
      const { connection } = subject
      await connection.query(`CREATE TABLE checked (
        id INT AUTO_INCREMENT PRIMARY KEY, size INT NOT NULL, label VARCHAR(3))`)
      const names = ["id", "size", "label"]
      for (const [row, expected] of [
        [["2", "many", "a"], /^2-2 size, none written: /],
        [["2", null, "a"], /^2-2 size, none written: It is empty, which means NULL/],
        [["2", "2", "four"], /^2-2 label, none written: It has 4 characters, and varchar\(3\)/],
        [["0", "2", "a"], /^2-2 id, none written: 0 asks the server for the next number/],
      ] as [Row, RegExp][]) {
        const phases: string[] = []
        const onProgress = ({ phase }: ImportProgress) => {
          phases.push(phase)
        }
        const rows: Row[] = [["1", "1", "🐬🐬🐬"], row]
        assert.match(
          told(await importInto(subject, "checked", names, rows, { onProgress })),
          expected,
        )
        same(phases, [])
      }
      assert.equal(await readValue(connection, "SELECT count(*) FROM checked"), "0")
    })
  })

  test("names the row that the server refuses, and keeps none", async () => {
    await onServers(async (subject) => {
      const { connection } = subject
      await connection.query(`CREATE TABLE owners (id INT PRIMARY KEY);
        CREATE TABLE items (id INT PRIMARY KEY, a INT, b INT, owner INT, UNIQUE KEY both_ones (a, b),
          CONSTRAINT small CHECK (b < 100), FOREIGN KEY (owner) REFERENCES owners (id))`)
      const names = ["id", "a", "b", "owner"]
      const good = numbered(2500, (id) => [id, id, "1", null])
      const withRow = (at: number, row: Row) => good.map((one, index) => (index === at ? row : one))
      for (const [row, expected] of [
        [["9999", "7", "1", null], /^2345-2345 a, b, none written: Duplicate entry/],
        [["8", "9999", "1", null], /^2345-2345 id, none written: Duplicate entry/],
        [["9999", "9999", "500", null], /^2345-2345 .*none written: .*small/],
        [["9999", "9999", "1", "5"], /^2345-2345 owner, none written: .*foreign key constraint/],
      ] as [Row, RegExp][]) {
        assert.match(told(await importInto(subject, "items", names, withRow(2344, row))), expected)
        assert.equal(await readValue(connection, "SELECT count(*) FROM items"), "0")
        assert.equal(connection.transactionState, "idle")
      }
      same(await importInto(subject, "items", names, good), { ok: true, count: 2500 })
    })
  })

  test("refuses what a server that is not strict would change", async () => {
    await onServers(async (subject) => {
      const { connection } = subject
      await connection.query("CREATE TABLE loose (id INT PRIMARY KEY, n DECIMAL(4,2))")
      await connection.query("SET SESSION sql_mode = ''")
      const rows: Row[] = [
        ["1", "1.5"],
        ["2", "1234"],
      ]
      assert.match(
        told(await importInto(subject, "loose", ["id", "n"], rows)),
        /^2-2 n, none written: The server would write another value than the one it was given: Out of range value for column 'n'\.$/,
      )
      assert.equal(await readValue(connection, "SELECT count(*) FROM loose"), "0")
    })
  })

  test("names the row whose text does not exist in the character set of its column", async () => {
    await onServers(async (subject) => {
      const { connection } = subject
      await connection.query(
        "CREATE TABLE western (id INT PRIMARY KEY, c CHAR(5) CHARACTER SET latin1)",
      )
      const rows: Row[] = [
        ["1", "é"],
        ["2", "日本"],
        ["3", "a"],
      ]
      assert.match(
        told(await importInto(subject, "western", ["id", "c"], rows)),
        /^2-2 (?:c|no column), none written: /,
      )
      assert.equal(await readValue(connection, "SELECT count(*) FROM western"), "0")
    })
  })

  test("says which rows stay in a table that cannot undo them", async () => {
    await onServers(async (subject) => {
      const { connection } = subject
      await connection.query("CREATE TABLE kept (id INT PRIMARY KEY, n INT) ENGINE = MyISAM")
      const rows: Row[] = [
        ["1", "1"],
        ["2", "2"],
        ["1", "3"],
        ["4", "4"],
      ]
      assert.match(
        told(await importInto(subject, "kept", ["id", "n"], rows)),
        /^3-3 id, 2 written: Duplicate entry/,
      )
      assert.equal(await readValue(connection, "SELECT group_concat(id) FROM kept"), "1,2")

      const controller = new AbortController()
      const stopped = await importInto(
        subject,
        "kept",
        ["id", "n"],
        numbered(3000, (id) => [`1${id.padStart(5, "0")}`, id]),
        {
          signal: controller.signal,
          onProgress: ({ rows: done }) => {
            if (done === 20) {
              controller.abort()
            }
          },
        },
      )
      const { written } = failureOf(stopped)
      assert.equal(written, 20)
      assert.match(told(stopped), /The import was cancelled\./)
      assert.equal(await readValue(connection, "SELECT count(*) - 2 FROM kept"), "20")
    })
  })

  test("can be cancelled, and writes nothing", async () => {
    await onServers(async (subject) => {
      const { connection } = subject
      await connection.query("CREATE TABLE stopped (id INT PRIMARY KEY)")
      const controller = new AbortController()
      const error = await errorOf(
        importInto(
          subject,
          "stopped",
          ["id"],
          numbered(5000, (id) => [id]),
          {
            signal: controller.signal,
            onProgress: () => controller.abort(),
          },
        ),
      )
      assert.ok(isCancelled(error), String(error))
      assert.equal(await readValue(connection, "SELECT count(*) FROM stopped"), "0")
      assert.equal(connection.transactionState, "idle")
    })
  })

  test("is refused on a read-only connection, and without a column", async () => {
    await onServers(async ({ connection }) => {
      await connection.query("CREATE TABLE shown (id INT PRIMARY KEY)")
    })
    await onServers(async (subject) => {
      const error = await errorOf(importInto(subject, "shown", ["id"], [["1"]]))
      assert.ok(error instanceof RefusedError)
      assert.match(error.message, /read-only/)
    }, true)
    await onServers(async (subject) => {
      assert.ok((await errorOf(importInto(subject, "shown", [], [[]]))) instanceof RefusedError)
    })
  })
})
