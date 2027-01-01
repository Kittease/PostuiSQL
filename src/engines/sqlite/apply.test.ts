// The change queue written in a real SQLite file: all of it or nothing, and never another row. It also
// runs as a native executable: see test/engines/sqlite/native.test.ts.
import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { errorOf } from "../../../test/helpers/connection.ts"
import { timeLimit } from "../../../test/helpers/speed.ts"
import { lockTimeoutMs, openFile, pause, same, withFile } from "../../../test/helpers/sqlite.ts"
import "../../../test/helpers/whole-runtime.ts"
import type { RelationRef } from "../../core/catalog.ts"
import type {
  ApplyFailure,
  ApplyResult,
  CellEdit,
  Change,
  ChangeCatalog,
  OriginalValue,
} from "../../core/change.ts"
import type { Connection } from "../../core/connection.ts"
import { ConnectionError, RefusedError } from "../../core/errors.ts"
import type { Value } from "../../core/result.ts"
import { applyChanges } from "./apply.ts"
import { createCatalogService } from "./catalog.ts"
import { runningOwners } from "./owner-process.ts"

const catalogs = createCatalogService()

const main = (name: string): RelationRef => ({ schema: "main", name })
const original = (column: string, value: Value): OriginalValue => ({ column, value })
const edit = (column: string, from: Value, value: Value): CellEdit => ({
  column,
  from,
  to: { kind: "value", value },
})

function update(
  id: string,
  table: string,
  key: OriginalValue,
  edits: readonly CellEdit[],
  values: readonly OriginalValue[] = [],
): Change {
  return { kind: "update", id, relation: main(table), key: [key], edits, original: values }
}

function insert(id: string, table: string, values: readonly (readonly [string, Value])[]): Change {
  return {
    kind: "insert",
    id,
    relation: main(table),
    values: values.map(([column, value]) => ({ column, to: { kind: "value", value } })),
  }
}

function remove(
  id: string,
  table: string,
  key: OriginalValue,
  values: readonly OriginalValue[] = [],
): Change {
  return { kind: "delete", id, relation: main(table), key: [key], original: values }
}

async function catalogOf(connection: Connection): Promise<ChangeCatalog> {
  const { relations, foreignKeys } = await catalogs.snapshot(connection)
  return { relations, foreignKeys }
}

async function apply(connection: Connection, changes: readonly Change[]): Promise<ApplyResult> {
  return applyChanges(connection, changes, await catalogOf(connection))
}

/** Applies a queue that must be refused, and checks that the file is as it was. */
async function refused(
  connection: Connection,
  tables: string,
  changes: readonly Change[],
): Promise<ApplyFailure> {
  const before = await contentOf(connection, tables)
  const result = await apply(connection, changes)
  assert.ok(!result.ok, "the queue was written")
  assert.equal(await contentOf(connection, tables), before)
  assert.equal(connection.transactionState, "idle")
  return result
}

/** The rows of some tables, separated by spaces, with their class. */
async function contentOf(connection: Connection, tables: string): Promise<string> {
  const contents: string[] = []
  for (const table of tables.split(" ")) {
    const { rows } = await connection.execute(`SELECT * FROM ${table}`, [])
    contents.push(JSON.stringify(rows))
  }
  return contents.join(" ")
}

const setup = `
  CREATE TABLE people (id INTEGER PRIMARY KEY, name TEXT NOT NULL COLLATE NOCASE, age INT, free);
  INSERT INTO people VALUES (1, 'Ada', 36, 1), (2, 'Alan', NULL, '1'), (3, 'Grace', 85, x'00ff');
  CREATE TABLE logs (line TEXT, size INT);
  INSERT INTO logs VALUES ('a', 1), ('b', 2), ('b', 2), ('c', NULL);
`

describe("a queue", () => {
  test("is written at once, and gives the rows as the file has them", async () => {
    await withFile(setup, async (connection) => {
      const result = await apply(connection, [
        update("u", "people", original("id", "1"), [edit("age", "36", "37")]),
        insert("i", "people", [["name", "Edsger"]]),
        remove("d", "people", original("id", "3"), [
          original("name", "Grace"),
          original("free", "\\x00ff"),
        ]),
        update("n", "people", original("id", "2"), [
          edit("age", null, "41"),
          edit("free", "1", null),
        ]),
      ])
      assert.ok(!result.ok)
      // The text `1` is not the number 1.
      same([result.changeId, result.column, result.problem], ["n", "free", "conflict"])

      const written = await apply(connection, [
        update("u", "people", original("id", "1"), [edit("age", "36", "37")]),
        insert("i", "people", [["name", "Edsger"]]),
        remove("d", "people", original("id", "3"), [original("name", "Grace")]),
      ])
      assert.ok(written.ok)
      same(
        written.applied.map(({ changeId, row }) => [
          changeId,
          row?.map(({ value }) => value) ?? null,
        ]),
        [
          ["i", ["4", "Edsger", null, null]],
          ["u", ["1", "Ada", "37", "1"]],
          ["d", null],
        ].sort(([a], [b]) => orderOf(written, a) - orderOf(written, b)),
      )
      assert.equal(
        await contentOf(connection, "people"),
        '[["1","Ada","37","1"],["2","Alan",null,"1"],["4","Edsger",null,null]]',
      )
      same(await apply(connection, []), { ok: true, applied: [] })
    })
  })

  test("writes nothing when a row changed elsewhere, and names the row", async () => {
    await withFile(setup, async (connection, file) => {
      const other = await openFile(file)
      const first = update("first", "people", original("id", "2"), [edit("age", null, "41")])
      const failureOf = async (sql: string, change: Change) => {
        await other.query(sql)
        const { changeId, column, problem, message } = await refused(connection, "people logs", [
          first,
          change,
        ])
        return [changeId, column, problem, message]
      }
      const age = update("age", "people", original("id", "1"), [edit("age", "36", "37")])
      try {
        same(await failureOf("UPDATE people SET age = 50 WHERE id = 1", age), [
          "age",
          "age",
          "conflict",
          "The row of main.people with id 1 changed since it was read (age). Nothing was written. Drop this change, refresh the rows, then make it again.",
        ])
        same(await failureOf("DELETE FROM people WHERE id = 1", age), [
          "age",
          null,
          "conflict",
          "The row of main.people with id 1 no longer exists. Nothing was written. Discard this change to apply the others.",
        ])
        // The column ignores the case of the letters, the comparison does not.
        const gone = remove("gone", "people", original("id", "3"), [original("name", "Grace")])
        const renamed = await failureOf("UPDATE people SET name = 'GRACE' WHERE id = 3", gone)
        same(renamed.slice(0, 3), ["gone", "name", "conflict"])
      } finally {
        await other.close()
      }
    })
  })

  test("that is stopped on the way writes nothing, and says what is known", async () => {
    // Each new line of the log takes about 20 s.
    const slow = `${setup}
      CREATE TRIGGER slow AFTER INSERT ON logs BEGIN
        UPDATE logs SET size = (WITH RECURSIVE n(i) AS
          (SELECT 1 UNION ALL SELECT i + 1 FROM n LIMIT 200000000) SELECT sum(i % 7) FROM n);
      END;`
    await withFile(slow, async (connection) => {
      const before = await contentOf(connection, "people logs")
      const catalog = await catalogOf(connection)
      const changes = [
        update("u", "people", original("id", "1"), [edit("age", "36", "37")]),
        insert("i", "logs", [["line", "x"]]),
      ]

      const late = await applyChanges(connection, changes, catalog, { timeoutMs: 150 })
      assert.ok(!late.ok)
      same([late.changeId, late.problem], [null, "error"])
      assert.equal(await contentOf(connection, "people logs"), before)

      const controller = new AbortController()
      const { signal } = controller
      const cancelled = errorOf(applyChanges(connection, changes, catalog, { signal }))
      await pause(150)
      controller.abort()
      assert.ok(!((await cancelled) instanceof ConnectionError))
      assert.equal(await contentOf(connection, "people logs"), before)

      const lost = errorOf(applyChanges(connection, changes, catalog))
      await pause(150)
      const [owner] = runningOwners()
      assert.ok(owner !== undefined)
      process.kill(owner, "SIGKILL")
      const error = await lost
      assert.ok(error instanceof ConnectionError)
      assert.equal(error.problem, "lost")
      assert.match(error.message, /the changes may have been written\. Refresh the rows/)
      assert.equal(await contentOf(connection, "people logs"), before)
    })
  })

  test("is refused on a read-only profile", async () => {
    await withFile(setup, async (_, file) => {
      const reader = await openFile(file, true)
      try {
        const error = await errorOf(apply(reader, [insert("i", "logs", [["line", "x"]])]))
        assert.ok(error instanceof RefusedError)
        assert.equal(error.message, "This profile is read-only. Nothing was written.")
      } finally {
        await reader.close()
      }
    })
  })

  test("of 1,000 changes takes one exchange, far below 400 ms", async () => {
    await withFile(setup, async (connection) => {
      await connection.query(
        "WITH RECURSIVE n(i) AS (SELECT 10 UNION ALL SELECT i + 1 FROM n LIMIT 1000) INSERT INTO people SELECT i, 'p' || i, 1, NULL FROM n",
      )
      const catalog = await catalogOf(connection)
      const changes = Array.from({ length: 1000 }, (_, index) =>
        update(`c${index}`, "people", original("id", String(index + 10)), [edit("age", "1", "2")]),
      )
      const start = performance.now()
      const result = await applyChanges(connection, changes, catalog)
      const took = performance.now() - start
      assert.ok(result.ok && result.applied.length === 1000)
      console.log(`${process.platform}: 1,000 changes in ${took.toFixed(1)} ms`)
      assert.ok(took < timeLimit(400), `${took} ms`)
    })
  })
})

/** The place of a change among those that were written. */
function orderOf(result: ApplyResult, id: unknown): number {
  return result.ok ? result.applied.findIndex(({ changeId }) => changeId === id) : -1
}

test("a locked file says so, and the same queue is written once it is free", async () => {
  await withFile(setup, async (connection, file) => {
    const other = await openFile(file)
    const changes = [
      update("u", "people", original("id", "1"), [edit("age", "36", "37")]),
      remove("d", "logs", original("rowid", "1"), [original("line", "a"), original("size", "1")]),
    ]
    await other.query("BEGIN IMMEDIATE; UPDATE people SET age = 99 WHERE id = 3")
    const { changeId, column, problem, message } = await refused(connection, "people logs", changes)
    same([changeId, column, problem], [null, null, "error"])
    assert.equal(
      message,
      `The file is locked: another program is using it, and was not done after ${lockTimeoutMs} ms. Try again when it is.`,
    )
    await other.query("COMMIT")
    await other.close()
    const result = await apply(connection, changes)
    assert.ok(result.ok)
    assert.equal(
      await contentOf(connection, "people logs"),
      '[["1","Ada","37","1"],["2","Alan",null,"1"],["3","Grace","99","\\\\x00ff"]] [["b","2"],["b","2"],["c",null]]',
    )
  })
})

describe("what SQLite refuses", () => {
  const rules = `
    CREATE TABLE parents (id INTEGER PRIMARY KEY, code TEXT UNIQUE);
    CREATE TABLE children (id INTEGER PRIMARY KEY, parent_id INT NOT NULL
      REFERENCES parents (id) DEFERRABLE INITIALLY DEFERRED, n INT CHECK (n > 0));
    CREATE TABLE ignored (id INTEGER PRIMARY KEY, n INT UNIQUE ON CONFLICT IGNORE);
    CREATE TABLE kept (id INTEGER PRIMARY KEY, n INT);
    CREATE TRIGGER keep BEFORE DELETE ON kept BEGIN SELECT RAISE(IGNORE); END;
    INSERT INTO parents VALUES (1, 'a'), (2, 'b');
    INSERT INTO children VALUES (1, 1, 5);
    INSERT INTO ignored VALUES (1, 1), (2, 2);
    INSERT INTO kept VALUES (1, 1);
  `
  const tables = "parents children ignored kept"

  test("is said of the change and of its column", async () => {
    await withFile(rules, async (connection) => {
      const good = insert("good", "parents", [["code", "c"]])
      const outcome = async (change: Change) => {
        const { changeId, column, problem } = await refused(connection, tables, [good, change])
        return [changeId, column, problem]
      }
      same(await outcome(insert("bad", "parents", [["code", "a"]])), ["bad", "code", "constraint"])
      same(
        await outcome(
          update("bad", "children", original("id", "1"), [edit("parent_id", "1", null)]),
        ),
        ["bad", "parent_id", "constraint"],
      )
      const check = await outcome(
        update("bad", "children", original("id", "1"), [edit("n", "5", "0")]),
      )
      same([check[0], check[2]], ["bad", "constraint"])
      // SQLite only looks at this key when everything is written, and does not say which row it is.
      same(
        await outcome(
          update("bad", "children", original("id", "1"), [edit("parent_id", "1", "9")]),
        ),
        [null, null, "constraint"],
      )
    })
  })

  test("is said too when SQLite only leaves the row as it was", async () => {
    await withFile(rules, async (connection) => {
      const messageOf = async (change: Change) => {
        const { changeId, problem, message } = await refused(connection, tables, [change])
        same([changeId, problem], ["c", "error"])
        return message
      }
      assert.match(
        await messageOf(insert("c", "ignored", [["n", "1"]])),
        /^SQLite did not add a row to main\.ignored: .* Nothing was written\.$/,
      )
      const conflict = update("c", "ignored", original("id", "1"), [edit("n", "1", "2")])
      assert.match(
        await messageOf(conflict),
        /^The row of main\.ignored with id 1 was left as it is/,
      )
      const protectedRow = remove("c", "kept", original("id", "1"), [original("n", "1")])
      assert.match(
        await messageOf(protectedRow),
        /^The row of main\.kept with id 1 was left as it is/,
      )
    })
  })
})

describe("never another row", () => {
  const logged = (line: Value, size: Value) => [original("line", line), original("size", size)]

  test("a row without a key is found by its number, among others that are equal", async () => {
    await withFile(setup, async (connection) => {
      const result = await apply(connection, [
        update("u", "logs", original("rowid", "3"), [edit("size", "2", "9")], logged("b", "2")),
        remove("d", "logs", original("rowid", "4"), logged("c", null)),
      ])
      assert.ok(result.ok)
      assert.equal(await contentOf(connection, "logs"), '[["a","1"],["b","2"],["b","9"]]')
    })
  })

  test("a number that was given to another row finds nothing", async () => {
    await withFile(setup, async (connection) => {
      // The last number is free again, and the next row takes it.
      await connection.query(
        "DELETE FROM logs WHERE line = 'c'; INSERT INTO logs VALUES ('d', NULL)",
      )
      const edited = update(
        "u",
        "logs",
        original("rowid", "4"),
        [edit("size", null, "9")],
        logged("c", null),
      )
      const reused = await refused(connection, "logs", [edited])
      same([reused.changeId, reused.problem], ["u", "conflict"])
      assert.match(
        reused.message,
        /The row of main\.logs with rowid 4 changed since it was read \(line\)/,
      )
      const gone = await refused(connection, "logs", [
        remove("d", "logs", original("rowid", "4"), logged("c", null)),
      ])
      same([gone.changeId, gone.column, gone.problem], ["d", "line", "conflict"])

      // VACUUM can number the rows again.
      await connection.query("DELETE FROM logs WHERE line = 'a'")
      await connection.query("VACUUM")
      const packed = update(
        "u",
        "logs",
        original("rowid", "1"),
        [edit("size", "1", "9")],
        logged("a", "1"),
      )
      assert.equal((await refused(connection, "logs", [packed])).problem, "conflict")
    })
  })

  test("a table without rowid is written by its key", async () => {
    const words = `
      CREATE TABLE words (word TEXT COLLATE NOCASE PRIMARY KEY, n INT) WITHOUT ROWID;
      INSERT INTO words VALUES ('one', 1), ('two', 2)`
    await withFile(words, async (connection) => {
      const result = await apply(connection, [
        update("u", "words", original("word", "two"), [edit("n", "2", "3")]),
      ])
      assert.ok(result.ok)
      assert.equal(await contentOf(connection, "words"), '[["one","1"],["two","3"]]')
      // Its key ignores the case: this is the row that took the place of the one that was read.
      await connection.query(
        "DELETE FROM words WHERE word = 'two'; INSERT INTO words VALUES ('TWO', 3)",
      )
      const replaced = await refused(connection, "words", [
        update("u", "words", original("word", "two"), [edit("n", "3", "4")]),
      ])
      assert.match(replaced.message, /with word two no longer exists/)
      // Nothing numbers its rows, so there is nothing to find them by.
      const numbered = await refused(connection, "words", [
        remove("d", "words", original("rowid", "1")),
      ])
      assert.match(numbered.message, /no such column: rowid/)
    })
  })

  test("a view is never written, even through the name of a column of its table", async () => {
    const view = `${setup} CREATE VIEW adults AS SELECT id, name FROM people WHERE age > 17;`
    await withFile(view, async (connection) => {
      const change = update("u", "adults", original("id", "1"), [edit("name", "Ada", "Bob")])
      const { changeId, message } = await refused(connection, "people", [change])
      assert.equal(changeId, "u")
      assert.match(message, /cannot modify adults because it is a view/)
    })
  })

  test("a column named rowid is a key like another one", async () => {
    // The number of the first row is 5, which is the text of the second one.
    const odd = `
      CREATE TABLE odd (rowid TEXT PRIMARY KEY, n INT);
      INSERT INTO odd (_rowid_, rowid, n) VALUES (5, 'x', 1), (6, '5', 2)`
    await withFile(odd, async (connection) => {
      const result = await apply(connection, [
        update("u", "odd", original("rowid", "5"), [edit("n", "2", "7")]),
      ])
      assert.ok(result.ok)
      assert.equal(await contentOf(connection, "odd"), '[["x","1"],["5","7"]]')
    })
  })
})
