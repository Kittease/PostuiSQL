// Which table each column of a result is from: what decides whether a cell can be edited, and in which
// row. It also runs as a native executable: see test/engines/sqlite/native.test.ts.
import assert from "node:assert/strict"
import { DatabaseSync } from "node:sqlite"
import { describe, test } from "node:test"
import { same } from "../../../test/helpers/sqlite.ts"
import { prepareWatched, sourcesOf } from "./sources.ts"

const setup = `
  CREATE TABLE people (id INTEGER PRIMARY KEY, name TEXT, boss_id INT);
  CREATE TABLE logs (line TEXT, size INT);
  CREATE TABLE odd (rowid TEXT, v);
  CREATE TABLE upper (ROWID TEXT, v);
  CREATE TABLE words (word TEXT PRIMARY KEY, v) WITHOUT ROWID;
  CREATE VIEW names AS SELECT name FROM people;
  CREATE VIEW bosses AS SELECT p.id, b.name FROM people p JOIN people b ON b.id = p.boss_id;
  CREATE VIEW grouped AS WITH c AS (SELECT * FROM people)
    SELECT p.id, b.name FROM c p JOIN c b ON b.id = p.boss_id;
  CREATE VIEW nested AS SELECT * FROM (SELECT id, name FROM bosses);
  CREATE VIEW numbered AS SELECT rowid, line FROM logs;
  CREATE VIEW "a ""b""" AS SELECT 1 AS one;
`

/** Where each column is from: `table.column`, `table#` for the number of the row, or `-`. */
function sources(sql: string, isWatched = true): string {
  const db = new DatabaseSync(":memory:")
  try {
    db.exec(setup)
    const { statement, reads } = prepareWatched(db, sql)
    return sourcesOf(db, sql, statement.columns(), isWatched ? reads : null)
      .map(({ table, column }) => (table === null ? "-" : `${table}${describeColumn(column)}`))
      .join(" ")
  } finally {
    db.close()
  }
}

function describeColumn(column: string | null): string {
  return column === null ? "#" : `.${column}`
}

describe("the columns of tables", () => {
  for (const [sql, expected] of [
    ["SELECT id, NAME AS n, id + 1 FROM People", "people.id people.name -"],
    ["SELECT * FROM (SELECT * FROM people) AS q", "people.id people.name people.boss_id"],
    ["WITH c AS (SELECT * FROM people) SELECT id FROM c", "people.id"],
    ["INSERT INTO people (name) VALUES ('a') RETURNING id, name", "people.id people.name"],
  ] as const) {
    test(sql, () => {
      assert.equal(sources(sql), expected)
    })
  }
})

describe("the number of a row", () => {
  for (const [sql, expected] of [
    ["SELECT rowid, * FROM logs", "logs# logs.line logs.size"],
    ['SELECT "rowid", line FROM (SELECT _rowid_ AS "rowid", line FROM logs)', "logs# logs.line"],
    ["SELECT oid, _rowid_ AS n FROM logs", "logs# logs#"],
    ["INSERT INTO logs VALUES ('a', 1) RETURNING rowid, line", "logs# logs.line"],
    // The key of this table is the number.
    ["SELECT rowid, name FROM people", "people.id people.name"],
    // A column has the name.
    ["SELECT rowid, v FROM odd", "odd.rowid odd.v"],
    ["SELECT * FROM odd", "odd.rowid odd.v"],
    ["SELECT _rowid_, v FROM odd", "- odd.v"],
    ["SELECT _rowid_, rowid, v FROM odd", "- - odd.v"],
    ["SELECT rowid, v FROM upper", "upper.ROWID upper.v"],
    ["SELECT _rowid_, v FROM upper", "- upper.v"],
  ] as const) {
    test(sql, () => {
      assert.equal(sources(sql), expected)
    })
  }

  test("does not exist without rowid, nor in a view", () => {
    assert.throws(() => sources("SELECT rowid, * FROM words"), /no such column: rowid/)
    assert.equal(sources("SELECT rowid, line FROM numbered"), "numbered.rowid numbered.line")
  })
})

describe("the columns of a view are not those of its tables", () => {
  for (const [sql, expected] of [
    ["SELECT * FROM names", "names.name"],
    // Two rows of `people` are in each of these: one has the id, the other one the name.
    ["SELECT * FROM bosses", "bosses.id bosses.name"],
    ["SELECT * FROM grouped", "grouped.id grouped.name"],
    ["SELECT * FROM nested", "nested.id nested.name"],
    ["SELECT id AS name, name AS id FROM bosses", "bosses.name bosses.id"],
    ["SELECT id AS other FROM bosses", "-"],
    ["SELECT p.id, b.name FROM people p, bosses b", "- -"],
    ["SELECT b.id, n.name FROM bosses b, names n", "- -"],
    // The table that no view reads is not concerned.
    ["SELECT l.rowid, l.line, n.name FROM logs l, names n", "logs# logs.line names.name"],
  ] as const) {
    test(sql, () => {
      assert.equal(sources(sql), expected)
    })
  }
})

test("when SQLite cannot tell what it reads, what may be another row has no source", () => {
  const unwatched = (sql: string) => sources(sql, false)
  // The name of one of the views can be written in more than one way.
  same(unwatched("SELECT rowid, * FROM logs"), "- - -")
  const db = new DatabaseSync(":memory:")
  try {
    db.exec(setup)
    db.exec('DROP VIEW "a ""b"""')
    const found = (sql: string) =>
      sourcesOf(db, sql, db.prepare(sql).columns(), null).map(
        ({ table, column }) => `${table ?? "-"}${describeColumn(column)}`,
      )
    same(found("SELECT rowid, * FROM logs"), ["logs#", "logs.line", "logs.size"])
    same(found("SELECT * FROM BOSSES"), ["-#", "-#"])
    same(found("SELECT rowid, v FROM odd"), ["odd.rowid", "odd.v"])
    same(found("SELECT oid, v FROM odd"), ["-#", "odd.v"])
  } finally {
    db.close()
  }
})
