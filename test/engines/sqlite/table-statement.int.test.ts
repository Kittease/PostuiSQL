// The `CREATE TABLE` that `sqlite_schema` keeps, read and changed.
import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { sqliteServer } from "../../../scripts/sqlite.ts"
import { sqliteDialect } from "../../../src/engines/sqlite/dialect.ts"
import {
  addColumn,
  addConstraint,
  readTableStatement,
  removeColumn,
  removeConstraint,
  replaceColumn,
  type TableStatement,
} from "../../../src/sql/table-statement.ts"
import { createDatabaseOn } from "../../helpers/db.ts"
import { unchangedTexts } from "../../helpers/table-statements.ts"

const typed = `CREATE TABLE "a, (b" ( -- the table, (
  id INTEGER CONSTRAINT pk PRIMARY KEY AUTOINCREMENT, -- the key, (1)
  [c,d] text NOT NULL ON CONFLICT ABORT DEFAULT ',)' COLLATE nocase, /* e, ( */ e,
  -- about f
  f text DEFAULT -1 CHECK (f <> ',)' AND /* ) */ f <> ')') CONSTRAINT u UNIQUE, -- f
  g int GENERATED ALWAYS AS (length(f) + 1) VIRTUAL,
  CONSTRAINT two UNIQUE ([c,d], e) CHECK (e <> ',')
) STRICT`
  // A strict table has no column without a type.
  .replace(" e,\n", " e any,\n")

describe("the statements of the file", () => {
  const db = createDatabaseOn(sqliteServer)
  const textOf = (name: string) =>
    db.run(`SELECT sql FROM sqlite_schema WHERE name = '${name.replaceAll("'", "''")}'`)
  const read = (name: string): TableStatement => {
    const table = readTableStatement(textOf(name), sqliteDialect)
    assert.ok(table !== null, name)
    return table
  }

  test("are the same once they are written again, for every table of the seed", () => {
    const virtual = "product_search"
    assert.equal(readTableStatement(textOf(virtual), sqliteDialect), null)
    const names = db
      .run(
        `SELECT name FROM sqlite_schema
         WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> '${virtual}'`,
      )
      .split("\n")
    // The 11 tables of the shop, and the 5 where SQLite keeps what the virtual one finds.
    assert.equal(names.length, 16)
    for (const name of names) {
      const { columns } = unchangedTexts(textOf(name), sqliteDialect)
      const expected = db.run(`SELECT name FROM pragma_table_xinfo('${name}') ORDER BY cid`)
      assert.equal(columns.map((column) => column.name).join("\n"), expected)
    }
  })

  test("are still accepted after each change", () => {
    db.run(typed)
    const name = "a, (b"
    let table = read(name)
    const step = (sql: string) => {
      db.run(`DROP TABLE "${name}"; ${sql}`)
      assert.equal(textOf(name), sql)
      table = read(name)
    }
    const column = (one: string) => {
      const found = table.columns.find((part) => part.name === one)
      assert.ok(found !== undefined, one)
      return found
    }
    unchangedTexts(table.sql, sqliteDialect)
    step(
      replaceColumn(table, column("f"), {
        name: null,
        type: "integer",
        nullable: false,
        default: { expression: "(1 + 2)" },
        dropsTextOptions: false,
      }),
    )
    step(
      replaceColumn(table, column("c,d"), {
        name: null,
        type: "blob",
        nullable: true,
        default: { expression: null },
        dropsTextOptions: true,
      }),
    )
    assert.equal(
      db.run(
        `SELECT name, type, "notnull", dflt_value FROM pragma_table_xinfo('${name}') ORDER BY cid`,
      ),
      "id|INTEGER|0|\nc,d|BLOB|0|\ne|ANY|0|\nf|INTEGER|1|1 + 2\ng|INT|0|",
    )
    step(addColumn(table, "h text -- h\n"))
    step(addConstraint(table, "CONSTRAINT three CHECK (h <> '')"))
    step(removeColumn(table, column("g")))
    const two = table.constraints.find((one) => one.kind === "unique" && one.name === "two")
    assert.ok(two !== undefined)
    step(removeConstraint(table, two))
    const key = table.constraints.find((one) => one.name === "u")
    assert.ok(key !== undefined)
    step(removeConstraint(table, key))
    assert.deepEqual(
      table.constraints.map((one) => `${one.kind} ${one.name ?? "-"}`),
      ["primary-key pk", "check -", "check two", "check three"],
    )
    for (const comment of ["-- the table, (", "-- the key, (1)", "/* e, ( */", "-- about f"]) {
      assert.ok(table.sql.includes(comment), comment)
    }
  })
})
