// The SQL that the change queue sends to SQLite, and what each statement does in a real file. It also
// runs as a native executable: see test/engines/sqlite/native.test.ts.
import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { same, withFile } from "../../../test/helpers/sqlite.ts"
import "../../../test/helpers/whole-runtime.ts"
import type { RelationRef } from "../../core/catalog.ts"
import type {
  Assignment,
  CellEdit,
  Change,
  ChangeCatalog,
  ChangeStatement,
  OriginalValue,
} from "../../core/change.ts"
import type { Connection } from "../../core/connection.ts"
import { RefusedError } from "../../core/errors.ts"
import type { Value } from "../../core/result.ts"
import { createCatalogService } from "./catalog.ts"
import { buildChangeSet, buildComparison } from "./changes.ts"

const catalogs = createCatalogService()

async function catalogOf(connection: Connection): Promise<ChangeCatalog> {
  const { relations, foreignKeys } = await catalogs.snapshot(connection)
  return { relations, foreignKeys }
}

const main = (name: string): RelationRef => ({ schema: "main", name })
const original = (column: string, value: Value): OriginalValue => ({ column, value })
const set = (column: string, value: Value): Assignment => ({ column, to: { kind: "value", value } })
const edit = (column: string, from: Value, value: Value): CellEdit => ({
  column,
  from,
  to: { kind: "value", value },
})
const toDefault = (column: string, from: Value): CellEdit => ({
  column,
  from,
  to: { kind: "default" },
})

function update(name: string, key: readonly OriginalValue[], edits: readonly CellEdit[]): Change {
  return { kind: "update", id: "u", relation: main(name), key, edits }
}

/** The only statement of a change. */
function statementOf(change: Change, catalog: ChangeCatalog): ChangeStatement {
  const { statements } = buildChangeSet([change], catalog)
  const [statement] = statements
  assert.ok(statement !== undefined && statements.length === 1)
  return statement
}

const setup = `
  CREATE TABLE orders (id INTEGER PRIMARY KEY, status TEXT COLLATE NOCASE, total REAL, "say ""hi""" ANY);
  CREATE TABLE logs (line TEXT, size INT);
  CREATE TABLE defaults (
    id INTEGER PRIMARY KEY, none, bare TEXT DEFAULT open, double TEXT DEFAULT "q ""r",
    single TEXT DEFAULT 'it''s', number INT DEFAULT -5, sum INT DEFAULT (1 + 2),
    yes INT DEFAULT true, day TEXT DEFAULT CURRENT_DATE, bytes BLOB DEFAULT x'00ff',
    bracketed TEXT DEFAULT [b r], empty DEFAULT NULL
  );
`

describe("the statements", () => {
  const snapshot = async (use: (catalog: ChangeCatalog) => void) =>
    withFile(setup, async (connection) => {
      use(await catalogOf(connection))
    })

  test("an update finds the row by its key, and compares what it replaces", async () => {
    await snapshot((catalog) => {
      const { sql, params, display } = statementOf(
        update(
          "orders",
          [original("id", "7")],
          [edit("status", "open", "it's"), edit("total", null, "3")],
        ),
        catalog,
      )
      assert.equal(
        sql,
        "UPDATE main.orders\nSET status = ?1,\n    total = ?2\nWHERE id = ?3\n  AND status IS ?4 COLLATE BINARY\n  AND total IS ?5\nRETURNING *",
      )
      same(params, ["it's", "3", "7", "open", null])
      assert.match(
        display,
        /SET status = 'it''s',\n {4}total = 3\.0\nWHERE id = 7\n {2}AND status IS 'open'/,
      )
      assert.match(display, /AND total IS NULL/)
    })
  })

  test("a deletion compares every value, and an insert gives its row back", async () => {
    await snapshot((catalog) => {
      const change: Change = {
        kind: "delete",
        id: "d",
        relation: main("orders"),
        key: [original("id", "7")],
        original: [original("status", null), original('say "hi"', "1")],
      }
      assert.equal(
        statementOf(change, catalog).sql,
        'DELETE FROM main.orders\nWHERE id = ?1\n  AND status IS ?2\n  AND "say ""hi""" IS ?3',
      )
      const insert = (values: readonly Assignment[]): Change => ({
        kind: "insert",
        id: "i",
        relation: main("orders"),
        values,
      })
      assert.equal(
        statementOf(insert([set("status", "new"), set("total", "1")]), catalog).sql,
        "INSERT INTO main.orders (status, total)\nVALUES (?1, ?2)\nRETURNING *",
      )
      assert.equal(
        statementOf(insert([{ column: "status", to: { kind: "default" } }]), catalog).sql,
        "INSERT INTO main.orders DEFAULT VALUES\nRETURNING *",
      )
    })
  })

  test("a row that only its number finds has all its values compared", async () => {
    await snapshot((catalog) => {
      const change: Change = {
        kind: "update",
        id: "u",
        relation: main("logs"),
        key: [original("rowid", "3")],
        edits: [edit("line", "a", "b")],
        original: [original("line", "a"), original("size", "1")],
      }
      assert.equal(
        statementOf(change, catalog).display,
        "UPDATE main.logs\nSET line = 'b'\nWHERE rowid = 3\n  AND line IS 'a' COLLATE BINARY\n  AND size IS 1\nRETURNING *",
      )
    })
  })

  test("a comparison tells what changed, or only whether the row is there", async () => {
    await snapshot((catalog) => {
      const change = update("orders", [original("id", "7")], [edit("status", "a", "b")])
      const statement = statementOf(change, catalog)
      same(buildComparison(statement, catalog), {
        sql: "SELECT iif(status IS ?1 COLLATE BINARY, 't', 'f') FROM main.orders\nWHERE id = ?2",
        params: ["a", "7"],
      })
      const removal: Change = {
        kind: "delete",
        id: "d",
        relation: main("orders"),
        key: [original("id", "7")],
        original: [],
      }
      assert.equal(
        buildComparison(statementOf(removal, catalog), catalog).sql,
        "SELECT 1 FROM main.orders\nWHERE id = ?1",
      )
    })
  })

  test("a row with NULL in its key is refused: another one can have the same", async () => {
    await snapshot((catalog) => {
      const change = update("orders", [original("id", null)], [edit("status", "a", "b")])
      assert.throws(
        () => buildChangeSet([change], catalog),
        (error: unknown) =>
          error instanceof RefusedError && /NULL in its primary key/.test(error.message),
      )
    })
  })
})

test("an update writes the default that an insert takes", async () => {
  await withFile(setup, async (connection) => {
    const catalog = await catalogOf(connection)
    const table = catalog.relations.find(({ name }) => name === "defaults")
    const columns = (table?.columns ?? []).map(({ name }) => name).filter((name) => name !== "id")
    assert.equal(columns.length, 11)
    await connection.query(
      `INSERT INTO defaults (id) VALUES (1);
       INSERT INTO defaults (id, ${columns.join(", ")}) VALUES (2, ${columns.map(() => "'x'").join(", ")})`,
    )
    const edits = columns.map((column) => toDefault(column, "x"))
    // `bytes` and `none` hold texts too, which the comparison has to find.
    const { sql, params } = statementOf(update("defaults", [original("id", "2")], edits), catalog)
    const { rowCount } = await connection.execute(sql, params)
    assert.equal(rowCount, 1)
    const { rows } = await connection.execute(
      `SELECT ${columns.map((name) => `typeof(${name}) || ' ' || quote(${name})`).join(", ")} FROM defaults ORDER BY id`,
      [],
    )
    same(rows[1], rows[0])
    same(rows[0]?.slice(0, 7), [
      "null NULL",
      "text 'open'",
      "text 'q \"r'",
      "text 'it''s'",
      "integer -5",
      "integer 3",
      "integer 1",
    ])
  })
})
