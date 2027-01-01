// From the rows that a statement gives to the file that a queue writes, as the interface goes through
// it: which cells can be edited, what the queue then holds, and what is sent. With Node only: what
// each part does natively is checked beside it.
import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { inventedProfile } from "../../../src/core/fakes/index.ts"
import type { ApplyResult, CatalogSnapshot, Engine, Row } from "../../../src/core/index.ts"
import { analyzeEditability, keyOfRow } from "../../../src/db/editability.ts"
import { rowNumberIn, wholeTableSql } from "../../../src/db/linked-rows.ts"
import { applyChanges } from "../../../src/engines/sqlite/apply.ts"
import { createCatalogService } from "../../../src/engines/sqlite/catalog.ts"
import { buildChangeSet, buildComparison } from "../../../src/engines/sqlite/changes.ts"
import type { SqliteConnection } from "../../../src/engines/sqlite/connection.ts"
import { sqliteDialect } from "../../../src/engines/sqlite/dialect.ts"
import { readPlan } from "../../../src/engines/sqlite/explain.ts"
import { OwnerProcess } from "../../../src/engines/sqlite/owner-process.ts"
import { createTypeRegistry } from "../../../src/engines/sqlite/types.ts"
import { addCondition, addSort } from "../../../src/sql/rewrite.ts"
import { ChangeQueue } from "../../../src/ui/queue/model.ts"
import { withFile } from "../../helpers/sqlite.ts"

const engine: Engine = {
  id: "sqlite",
  name: "SQLite",
  capabilities: {
    schemas: true,
    databases: false,
    readOnly: true,
    explain: "plan",
    enforcesSizes: false,
  },
  profile: inventedProfile,
  types: (definitions) => createTypeRegistry(definitions),
  dialect: sqliteDialect,
  describeServer: ({ version }) => `SQLite ${version}`,
  rowSecurity: null,
  buildChanges: buildChangeSet,
  buildComparison,
  readPlan,
}

const catalogs = createCatalogService()

const setup = `
  CREATE TABLE people (id INTEGER PRIMARY KEY, name TEXT, boss_id INT);
  INSERT INTO people VALUES (1, 'Ada', NULL), (2, 'Alan', 1), (3, 'Grace', 1);
  CREATE VIEW bosses AS SELECT p.id, b.name FROM people p JOIN people b ON b.id = p.boss_id;
  CREATE TABLE logs (line TEXT, size INT);
  INSERT INTO logs VALUES ('a', 1), ('b', 2), ('b', 2), ('c', 3);
  CREATE TABLE words (word TEXT PRIMARY KEY, n INT) WITHOUT ROWID;
  INSERT INTO words VALUES ('one', 1), ('two', 2);
  CREATE TABLE odd (rowid TEXT, n INT);
  INSERT INTO odd (_rowid_, rowid, n) VALUES (5, 'x', 1), (6, '5', 2);
  CREATE TABLE keyed_odd (rowid TEXT PRIMARY KEY, n INT);
  INSERT INTO keyed_odd (_rowid_, rowid, n) VALUES (5, 'x', 1), (6, '5', 2);
`

/** The statement that opens a table or a view. */
function opening(catalog: CatalogSnapshot, name: string): string {
  const relation = { schema: "main", name }
  return wholeTableSql(relation, sqliteDialect, rowNumberIn(catalog, relation))
}

/** Edits the cell of a column in the first row that `isRow` takes. Gives why it is locked, or null. */
async function editCell(
  connection: SqliteConnection,
  queue: ChangeQueue,
  sql: string,
  [name, to]: readonly [column: string, value: string],
  isRow: (row: Row) => boolean,
): Promise<string | null> {
  const { fields, rows } = await connection.execute(sql, [])
  const { columns } = analyzeEditability(fields, sql, await catalogs.snapshot(connection), engine)
  const index = fields.findIndex((field) => field.name === name)
  const target = columns[index]
  const row = rows.find(isRow)
  assert.ok(target !== undefined && row !== undefined)
  if (target.kind === "locked") {
    return target.reason
  }
  const key = keyOfRow(target.key, row)
  assert.ok(key !== null)
  const { relation, column, compared = [] } = target
  queue.update(
    {
      kind: "stored",
      relation,
      key,
      original: compared.map((one) => ({ column: one.column, value: row[one.field] ?? null })),
    },
    { column, from: row[index] ?? null, to: { kind: "value", value: to } },
  )
  return null
}

async function write(connection: SqliteConnection, queue: ChangeQueue): Promise<ApplyResult> {
  return applyChanges(connection, queue.changes, await catalogs.snapshot(connection))
}

async function rowsOf(connection: SqliteConnection, table: string): Promise<readonly Row[]> {
  return (await connection.execute(`SELECT * FROM ${table}`, [])).rows
}

describe("a row is edited where it is", () => {
  test("in a table without a key, which is opened with the number of its rows", async () => {
    await withFile(setup, async (connection) => {
      const catalog = await catalogs.snapshot(connection)
      const whole = opening(catalog, "logs")
      assert.equal(whole, "SELECT rowid, * FROM main.logs")
      const filtered = addSort(
        addCondition(
          whole,
          { kind: "column", column: "size", operator: "=", values: ["2"] },
          sqliteDialect,
        ),
        { kind: "column", column: "line", descending: true },
        sqliteDialect,
      )
      // The filter goes in the statement, so its columns are still those of the table.
      assert.match(filtered, /^SELECT rowid, \* FROM main\.logs\s+WHERE /)
      const queue = new ChangeQueue()
      const isThird = ([number]: Row) => number === "3"
      assert.equal(await editCell(connection, queue, filtered, ["size", "9"], isThird), null)
      assert.ok((await write(connection, queue)).ok)
      assert.deepEqual(await rowsOf(connection, "logs"), [
        ["a", "1"],
        ["b", "2"],
        ["b", "9"],
        ["c", "3"],
      ])
    })
  })

  test("in a table without rowid, and with a key that is named rowid", async () => {
    await withFile(setup, async (connection) => {
      const catalog = await catalogs.snapshot(connection)
      const queue = new ChangeQueue()
      const words = opening(catalog, "words")
      assert.equal(words, "SELECT * FROM main.words")
      const isSecond = ([key]: Row) => key === "two" || key === "5"
      assert.equal(await editCell(connection, queue, words, ["n", "7"], isSecond), null)
      const odd = opening(catalog, "keyed_odd")
      assert.equal(await editCell(connection, queue, odd, ["n", "8"], isSecond), null)
      assert.ok((await write(connection, queue)).ok)
      assert.deepEqual(await rowsOf(connection, "words"), [
        ["one", "1"],
        ["two", "7"],
      ])
      assert.deepEqual(await rowsOf(connection, "keyed_odd"), [
        ["x", "1"],
        ["5", "8"],
      ])
    })
  })
})

describe("nothing is edited when its row is uncertain", () => {
  for (const [sql, column, reason] of [
    ["SELECT * FROM main.bosses", "name", "bosses is a view"],
    ["SELECT p.id, b.name FROM people p, bosses b", "name", /computes this value/],
    ["SELECT a.id, b.name FROM people a JOIN people b", "name", /more than once/],
    ["SELECT * FROM main.odd", "n", "odd has no primary key"],
    ["SELECT _rowid_, rowid, n FROM odd", "n", "odd has no primary key"],
    ["SELECT _rowid_, n FROM keyed_odd", "n", "keyed_odd.rowid is not in the result"],
    ["SELECT _rowid_, rowid, n FROM keyed_odd", "n", "keyed_odd.rowid is not in the result"],
    ["SELECT rowid, size FROM logs", "size", /when logs\.rowid and all its columns are in the/],
    ["SELECT line, size FROM logs", "size", /when logs\.rowid and all its columns are in the/],
  ] as const) {
    test(sql, async () => {
      await withFile(setup, async (connection) => {
        const queue = new ChangeQueue()
        const lock = await editCell(connection, queue, sql, [column, "z"], () => true)
        if (typeof reason === "string") {
          assert.equal(lock, reason)
        } else {
          assert.match(lock ?? "", reason)
        }
        assert.deepEqual(queue.changes, [])
      })
    })
  }
})

test("a queue is one message, and a conflict asks once more what changed", async (t) => {
  await withFile(setup, async (connection) => {
    const catalog = await catalogs.snapshot(connection)
    const people = opening(catalog, "people")
    const queue = new ChangeQueue()
    for (const id of ["1", "2", "3"]) {
      const isRow = ([key]: Row) => key === id
      assert.equal(await editCell(connection, queue, people, ["name", `p${id}`], isRow), null)
    }
    queue.insert({ schema: "main", name: "people" }, [])
    const ask = t.mock.method(OwnerProcess.prototype, "ask")
    const asked = () => ask.mock.calls.map(({ arguments: [question] }) => question.kind)
    const first = await applyChanges(connection, queue.changes, catalog)
    assert.ok(first.ok && first.applied.length === 4)
    assert.deepEqual(asked(), ["list"])

    // The same queue again: the rows no longer have the names that were read.
    const second = await applyChanges(connection, queue.changes, catalog)
    assert.ok(!second.ok && second.problem === "conflict" && second.column === "name")
    assert.deepEqual(asked(), ["list", "list", "list"])
    assert.deepEqual(
      (await rowsOf(connection, "people")).map(([id, name]) => [id, name]),
      [
        ["1", "p1"],
        ["2", "p2"],
        ["3", "p3"],
        ["4", null],
      ],
    )
  })
})
