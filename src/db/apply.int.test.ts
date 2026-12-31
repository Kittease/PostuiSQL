// Applies queues to a real server. `test/connection-native.int.test.ts` compiles this file and runs
// it again as a native executable.
import assert from "node:assert/strict"
import { test } from "node:test"
import {
  connectionErrorOf,
  connectionsTo,
  errorOf,
  pgErrorOf,
  readValue,
  same,
} from "../../test/helpers/connection.ts"
import { createTestDatabase } from "../../test/helpers/db.ts"
import type { ApplyFailure, ApplyResult, CellEdit, Change, OriginalValue } from "../core/change.ts"
import type { Connection, RequestOptions } from "../core/connection.ts"
import { RefusedError } from "../core/errors.ts"
import type { Value } from "../core/result.ts"
import { createCatalogService } from "../engines/postgresql/catalog.ts"
import { applyChanges } from "../engines/postgresql/data.ts"

const db = createTestDatabase()
db.psql(`
  CREATE TABLE notes (
    id int PRIMARY KEY, text varchar(10), size int CHECK (size > 0), doc json,
    double int GENERATED ALWAYS AS (size * 2) STORED
  );
  CREATE TABLE more_notes () INHERITS (notes);
  CREATE TABLE links (
    id int PRIMARY KEY, note int REFERENCES notes DEFERRABLE INITIALLY DEFERRED
  );
  CREATE TABLE guarded (id int PRIMARY KEY, text text);
  CREATE FUNCTION skip() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN RETURN NULL; END';
  CREATE TRIGGER skip BEFORE INSERT OR UPDATE OR DELETE ON guarded
    FOR EACH ROW WHEN (pg_trigger_depth() = 0) EXECUTE FUNCTION skip();
  CREATE TABLE fatal (id int PRIMARY KEY);
  CREATE FUNCTION hang_up() RETURNS trigger LANGUAGE plpgsql
    AS 'BEGIN PERFORM pg_terminate_backend(pg_backend_pid()); RETURN NULL; END';
  CREATE CONSTRAINT TRIGGER hang_up AFTER INSERT ON fatal DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION hang_up();
  GRANT USAGE ON SCHEMA public TO readonly;
  GRANT SELECT ON notes TO readonly`)
const { targetWith, withConnection } = connectionsTo(db)
const catalogs = createCatalogService()

/** Puts back the rows the tests change. */
function resetNotes(): void {
  db.psql(`
    TRUNCATE notes, links, guarded;
    INSERT INTO notes VALUES (1, 'one', 1, '{"a":  1}'), (2, 'two', 2, NULL), (3, NULL, 3, NULL);
    ALTER TABLE guarded DISABLE TRIGGER skip;
    INSERT INTO guarded VALUES (1, 'one');
    ALTER TABLE guarded ENABLE TRIGGER skip`)
}

const notes = () => db.psql("SELECT id, text, size FROM notes ORDER BY id")
const untouched = "1|one|1\n2|two|2\n3||3"

async function apply(
  connection: Connection,
  changes: readonly Change[],
  options: RequestOptions = {},
): Promise<ApplyResult> {
  const { relations, foreignKeys } = await catalogs.snapshot(connection)
  return applyChanges(connection, changes, { relations, foreignKeys }, options)
}

/** Applies changes that must fail, and checks that the session can go on. */
async function failureOf(
  connection: Connection,
  changes: readonly Change[],
  options: RequestOptions = {},
): Promise<ApplyFailure> {
  const result = await apply(connection, changes, options)
  if (result.ok) {
    throw new Error("The changes were applied.")
  }
  assert.equal(connection.transactionState, "idle")
  return result
}

const at = (name: string) => ({ schema: "public", name })
const keyOf = (id: string): OriginalValue[] => [{ column: "id", value: id }]

function insert(id: string, table: string, values: readonly (readonly [string, Value])[]): Change {
  return {
    kind: "insert",
    id,
    relation: at(table),
    values: values.map(([column, value]) => ({ column, to: { kind: "value", value } })),
  }
}

/** @param edits the column, its former value and the new one. */
function update(
  id: string,
  table: string,
  row: string,
  edits: readonly (readonly [string, Value, Value])[],
): Change {
  return {
    kind: "update",
    id,
    relation: at(table),
    key: keyOf(row),
    edits: edits.map(
      ([column, from, value]): CellEdit => ({ column, from, to: { kind: "value", value } }),
    ),
  }
}

function remove(
  id: string,
  table: string,
  row: string,
  original: readonly OriginalValue[] = [],
): Change {
  return { kind: "delete", id, relation: at(table), key: keyOf(row), original }
}

/** The rows of a result as `column=value`, by change. */
function appliedRows(result: ApplyResult): Map<string, string[] | null> {
  assert.ok(result.ok, result.ok ? "" : result.message)
  return new Map(
    result.applied.map(({ changeId, row }) => [
      changeId,
      row === null ? null : row.map(({ column, value }) => `${column}=${value ?? "NULL"}`),
    ]),
  )
}

/** A row of the database, written as `appliedRows` does. */
async function storedRow(connection: Connection, table: string, id: string): Promise<string[]> {
  const { fields, rows } = await connection.execute(`SELECT * FROM ${table} WHERE id = $1`, [id])
  return fields.map(({ name }, index) => `${name}=${rows[0]?.[index] ?? "NULL"}`)
}

test("three changes to two tables are applied, and the rows are those of the database", async () => {
  await withConnection(targetWith(), async (connection) => {
    const [customer, order, gone] = db
      .psql(
        `SELECT name FROM customers WHERE id = 1; SELECT status FROM orders WHERE id = 1042;
         SELECT max(id) FROM orders`,
      )
      .split("\n")
    const result = await apply(connection, [
      update("edit customer", "customers", "1", [["name", customer ?? "", "Ada O'Neil"]]),
      insert("add order", "orders", [
        ["id", "-1"],
        ["customer_id", "1"],
        ["total", "12.50"],
      ]),
      update("edit order", "orders", "1042", [
        ["status", order ?? "", order === "paid" ? "shipped" : "paid"],
      ]),
      remove("delete order", "orders", gone ?? ""),
    ])
    const rows = appliedRows(result)
    same([...rows.keys()].sort(), ["add order", "delete order", "edit customer", "edit order"])
    assert.equal(rows.get("delete order"), null)
    same(rows.get("edit customer"), await storedRow(connection, "customers", "1"))
    same(rows.get("add order"), await storedRow(connection, "orders", "-1"))
    same(rows.get("edit order"), await storedRow(connection, "orders", "1042"))
    assert.ok(rows.get("edit customer")?.includes("name=Ada O'Neil"))
    // What the server filled in is there too.
    assert.ok(rows.get("add order")?.includes("currency=EUR"))
    assert.equal(db.psql(`SELECT count(*) FROM orders WHERE id = ${gone}`), "0")
    assert.equal(connection.transactionState, "idle")
  })
})

test("changes to one row are written together, and each gets the row", async () => {
  resetNotes()
  await withConnection(targetWith(), async (connection) => {
    const result = await apply(connection, [
      update("text", "notes", "1", [["text", "one", "ONE"]]),
      update("nothing", "notes", "2", []),
      update("size", "notes", "1", [["size", "1", "5"]]),
      update("edit", "notes", "3", [["size", "3", "4"]]),
      remove("delete", "notes", "3", [{ column: "text", value: null }]),
    ])
    const rows = appliedRows(result)
    const written = ["id=1", "text=ONE", "size=5", 'doc={"a":  1}', "double=10"]
    same(rows.get("text"), written)
    same(rows.get("size"), written)
    assert.equal(rows.get("edit"), null)
    assert.equal(rows.get("delete"), null)
    assert.equal(rows.has("nothing"), false)
    assert.equal(notes(), "1|ONE|5\n2|two|2")
  })
})

test("a row changed by another connection aborts everything and is named", async () => {
  resetNotes()
  await withConnection(targetWith(), async (connection) => {
    await withConnection(targetWith(), async (other) => {
      await other.query("UPDATE notes SET size = 9 WHERE id = 2")
      const stale = await failureOf(connection, [
        update("first", "notes", "1", [["text", "one", "ONE"]]),
        update("text", "notes", "2", [["text", "two", "TWO"]]),
        update("size", "notes", "2", [["size", "2", "5"]]),
      ])
      same(
        [stale.problem, stale.changeId, stale.column, stale.message],
        [
          "conflict",
          "size",
          "size",
          "The row of public.notes with id 2 changed since it was read (size). Nothing was written. Drop this change, refresh the rows, then make it again.",
        ],
      )
      assert.equal(stale.error, null)
      assert.equal(notes(), "1|one|1\n2|two|9\n3||3")

      // Every column that changed is in the message, NULL and types without `=` included.
      await other.query(`UPDATE notes SET text = NULL, doc = '{"a": 1}' WHERE id = 1`)
      const original: OriginalValue[] = [
        { column: "text", value: "one" },
        { column: "size", value: "1" },
        { column: "doc", value: '{"a":  1}' },
      ]
      const several = await failureOf(connection, [remove("delete", "notes", "1", original)])
      same([several.problem, several.changeId, several.column], ["conflict", "delete", "text"])
      assert.match(several.message, /with id 1 changed since it was read \(text, doc\)/)

      await other.query("DELETE FROM notes WHERE id = 3")
      for (const change of [
        update("gone", "notes", "3", [["size", "3", "5"]]),
        remove("gone", "notes", "3"),
      ]) {
        const gone = await failureOf(connection, [change])
        same([gone.problem, gone.changeId, gone.column], ["conflict", "gone", null])
        assert.match(gone.message, /^The row of public\.notes with id 3 no longer exists\./)
      }
      assert.equal(notes(), "1||1\n2|two|9")
    })
  })
})

test("a row that another connection is changing is waited for", async () => {
  resetNotes()
  await withConnection(targetWith(), async (connection) => {
    await withConnection(targetWith(), async (other) => {
      await other.query("BEGIN; UPDATE notes SET size = 9 WHERE id = 2")
      const failure = failureOf(connection, [update("a", "notes", "2", [["size", "2", "5"]])])
      const waiting =
        "SELECT count(*) FROM pg_locks WHERE NOT granted AND transactionid = pg_current_xact_id()::xid"
      const deadline = Date.now() + 10_000
      while ((await readValue(other, waiting)) === "0") {
        assert.ok(Date.now() < deadline, "The change did not wait for the row.")
      }
      await other.query("COMMIT")
      const { problem, column } = await failure
      same([problem, column], ["conflict", "size"])
    })
  })
})

test("a violated constraint is named and nothing is written", async () => {
  resetNotes()
  await withConnection(targetWith(), async (connection) => {
    const edit = update("fine", "notes", "1", [["text", "one", "ONE"]])
    const taken = await failureOf(connection, [edit, insert("taken", "notes", [["id", "2"]])])
    same(
      [taken.problem, taken.changeId, taken.error?.code, taken.error?.constraint],
      ["constraint", "taken", "23505", "notes_pkey"],
    )
    assert.match(taken.message, /"notes_pkey"/)

    const check = await failureOf(connection, [
      edit,
      update("check", "notes", "2", [["size", "2", "0"]]),
    ])
    same(
      [check.problem, check.changeId, check.error?.constraint],
      ["constraint", "check", "notes_size_check"],
    )

    const missing = await failureOf(connection, [edit, insert("null", "notes", [["id", null]])])
    same([missing.problem, missing.changeId, missing.column], ["constraint", "null", "id"])

    // Checked at the commit: no single change is at fault for the server.
    const deferred = await failureOf(connection, [
      edit,
      insert("link", "links", [
        ["id", "1"],
        ["note", "99"],
      ]),
    ])
    same(
      [deferred.problem, deferred.changeId, deferred.error?.constraint],
      ["constraint", null, "links_note_fkey"],
    )
    assert.equal(notes(), untouched)
    assert.equal(db.psql("SELECT count(*) FROM links"), "0")
  })
})

test("a value that its column does not take is reported with the column", async () => {
  resetNotes()
  await withConnection(targetWith(), async (connection) => {
    const wrong = await failureOf(connection, [
      update("text", "notes", "1", [["text", "one", "ONE"]]),
      update("size", "notes", "1", [["size", "1", "big"]]),
    ])
    same([wrong.problem, wrong.changeId, wrong.column], ["constraint", "size", "size"])
    assert.match(wrong.message, /^size: "big" is not a valid integer/)

    const long = await failureOf(connection, [
      update("long", "notes", "1", [["text", "one", "much too long"]]),
    ])
    same([long.problem, long.changeId, long.error?.code], ["constraint", "long", "22001"])
    assert.equal(notes(), untouched)
  })
})

test("a missing privilege is reported, and any other error too", async () => {
  resetNotes()
  const edit = update("edit", "notes", "1", [["text", "one", "ONE"]])
  await withConnection(targetWith({ user: "readonly" }), async (connection) => {
    const denied = await failureOf(connection, [edit])
    same([denied.problem, denied.changeId, denied.error?.code], ["permission", "edit", "42501"])
  })
  await withConnection(targetWith(), async (connection) => {
    const unknown = await failureOf(connection, [insert("lost", "nowhere", [["id", "1"]])])
    same([unknown.problem, unknown.changeId, unknown.error?.code], ["error", "lost", "42P01"])
  })
  assert.equal(notes(), untouched)
})

test("a statement that does not write exactly one row is not a conflict", async () => {
  resetNotes()
  await withConnection(targetWith(), async (connection) => {
    for (const change of [
      update("a", "guarded", "1", [["text", "one", "ONE"]]),
      remove("a", "guarded", "1"),
    ]) {
      const kept = await failureOf(connection, [change])
      same([kept.problem, kept.changeId], ["error", "a"])
      assert.equal(kept.error, null)
      assert.match(kept.message, /id 1 was left as it is by the server: a trigger/)
    }
    const skipped = await failureOf(connection, [insert("a", "guarded", [["id", "2"]])])
    same([skipped.problem, skipped.changeId], ["error", "a"])
    assert.match(skipped.message, /did not add exactly one row to public\.guarded/)

    db.psql("INSERT INTO more_notes VALUES (1, 'one', 1)")
    const twice = await failureOf(connection, [update("a", "notes", "1", [["text", "one", "ONE"]])])
    same([twice.problem, twice.changeId], ["error", "a"])
    assert.match(twice.message, /with id 1 is not the only one with this key/)
    assert.equal(db.psql("SELECT count(*) FROM notes WHERE text = 'ONE'"), "0")
  })
})

test("a read-only session refuses before anything is sent", async () => {
  resetNotes()
  await withConnection(targetWith({ readOnly: true }), async (connection) => {
    const pid = await readValue(connection, "SELECT pg_backend_pid()")
    // The server remembers the last statement of each session.
    const last = () => db.psql(`SELECT query, query_start FROM pg_stat_activity WHERE pid = ${pid}`)
    const { relations, foreignKeys } = await catalogs.snapshot(connection)
    const before = last()
    assert.notEqual(before, "")
    const error = await errorOf(
      applyChanges(connection, [remove("a", "notes", "1")], { relations, foreignKeys }),
    )
    assert.ok(error instanceof RefusedError, String(error))
    assert.equal(error.message, "This profile is read-only. Nothing was written.")
    // The server also works for others meanwhile, such as an autovacuum: that must not count.
    await withConnection(targetWith(), async (other) => {
      await other.query("ANALYZE notes")
      assert.equal(last(), before)
    })
  })
  assert.equal(notes(), untouched)
})

test("an open transaction of the user is left alone", async () => {
  resetNotes()
  await withConnection(targetWith(), async (connection) => {
    await catalogs.snapshot(connection)
    await connection.query("BEGIN")
    const error = await errorOf(apply(connection, [remove("a", "notes", "1")]))
    assert.ok(error instanceof RefusedError, String(error))
    assert.equal(connection.transactionState, "in-transaction")
  })
  assert.equal(notes(), untouched)
})

test("cancelling writes nothing and rejects, while a time limit names the change", async () => {
  resetNotes()
  await withConnection(targetWith(), async (connection) => {
    await withConnection(targetWith(), async (other) => {
      await other.query("BEGIN; UPDATE notes SET size = 9 WHERE id = 2")
      const changes = [
        update("free", "notes", "1", [["size", "1", "5"]]),
        update("locked", "notes", "2", [["size", "2", "5"]]),
      ]
      const slow = await failureOf(connection, changes, { timeoutMs: 100 })
      same([slow.problem, slow.changeId, slow.error?.code], ["error", "locked", "57014"])

      const abort = new AbortController()
      setTimeout(() => abort.abort(), 100)
      const cancelled = await pgErrorOf(apply(connection, changes, { signal: abort.signal }))
      assert.equal(cancelled.code, "57014")
      assert.equal(connection.transactionState, "idle")
      await other.query("ROLLBACK")
    })
  })
  assert.equal(notes(), untouched)
})

test("a connection lost during the commit says that the changes may be written", async () => {
  await withConnection(targetWith(), async (connection) => {
    const error = await connectionErrorOf(apply(connection, [insert("a", "fatal", [["id", "1"]])]))
    assert.equal(error.problem, "lost")
    assert.match(error.message, /they may have been written\. Refresh the rows/)
  })
})

test("nothing to write sends nothing", async () => {
  await withConnection(targetWith(), async (connection) => {
    await catalogs.snapshot(connection)
    await connection.query("BEGIN")
    // It would be refused if it started a transaction.
    const result = await apply(connection, [update("a", "notes", "1", [])])
    assert.equal(appliedRows(result).size, 0)
  })
})
