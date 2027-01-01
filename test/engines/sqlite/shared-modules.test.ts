// What the modules that serve every engine do with what a real SQLite file answers, where it differs
// from PostgreSQL.
import assert from "node:assert/strict"
import { test } from "node:test"
import { findRelation } from "../../../src/cli/relation.ts"
import { foreignKeysOf } from "../../../src/db/catalog.ts"
import { cellChecks } from "../../../src/db/import-check.ts"
import { createCatalogService } from "../../../src/engines/sqlite/catalog.ts"
import { sqliteDialect } from "../../../src/engines/sqlite/dialect.ts"
import { sqliteEngine as engine } from "../../../src/engines/sqlite/sqlite.engine.ts"
import { addCondition, readFilters } from "../../../src/sql/rewrite.ts"
import { columnsOf } from "../../../src/ui/run/rows.ts"
import { relationLayout } from "../../../src/ui/structure/sections.ts"
import { withFile } from "../../helpers/sqlite.ts"

const catalogs = createCatalogService()

const setup = `
  CREATE TABLE Notes (id INTEGER PRIMARY KEY, Title VARCHAR(3), price numeric(3,1), done BOOLEAN);
  INSERT INTO Notes VALUES (1, 'longer than three', 1234.56, 1), (2, 'b', 2, 0);
  CREATE INDEX notes_title ON Notes (Title) WHERE price > 1 AND done;
  CREATE INDEX notes_price ON Notes (price);
`

test("a value that was TRUE in a condition finds the same rows once it is read and written again", async () => {
  await withFile(setup, async (connection) => {
    for (const [word, id] of [
      ["TRUE", "1"],
      ["false", "2"],
    ] as const) {
      const filters = readFilters(`SELECT id FROM Notes WHERE done = ${word}`, sqliteDialect)
      const [condition] = filters?.conditions ?? []
      assert.ok(condition)
      assert.equal(condition.kind, "column")
      const again = addCondition("SELECT id FROM Notes", condition, sqliteDialect)
      assert.deepEqual((await connection.execute(again, [])).rows, [[id]], again)
    }
  })
})

test("the column that sorts the rows is marked, whatever the case of its name", async () => {
  await withFile(setup, async (connection) => {
    const sql = "SELECT * FROM Notes ORDER BY TITLE DESC"
    const { fields } = await connection.execute(sql, [])
    const sorts = readFilters(sql, sqliteDialect)?.sorts ?? []
    const columns = columnsOf(fields, engine.types([]), null, sorts, sqliteDialect)
    assert.deepEqual(
      columns.map(({ sort }) => sort),
      [null, "descending", null, null],
    )
  })
})

test("the Structure tab shows which rows a partial index has", async () => {
  await withFile(setup, async (connection) => {
    const snapshot = await catalogs.snapshot(connection)
    const relation = findRelation(snapshot, "Notes", sqliteDialect)
    const detail = await catalogs.detail(connection, relation)
    const layout = relationLayout(relation, detail, foreignKeysOf(snapshot, relation), engine)
    const texts = layout.rows.map((row) => row?.cells.join(" | ") ?? "")
    const ends = (name: string) =>
      texts.find((text) => text.startsWith(`${name} |`))?.replace(/^.*\| /, "")
    assert.equal(ends("notes_title"), "btree (Title) WHERE price > 1 AND done")
    assert.equal(ends("notes_price"), "btree (price)")
  })
})

test("the command line finds a table whatever the case, unless the schema is another one", async () => {
  await withFile(setup, async (connection) => {
    const snapshot = await catalogs.snapshot(connection)
    for (const text of ["Notes", "notes", "NOTES", "main.notes", 'MAIN."notes"']) {
      assert.equal(findRelation(snapshot, text, sqliteDialect).name, "Notes", text)
    }
    assert.throws(() => findRelation(snapshot, "temp.notes", sqliteDialect), /There is no table/)
  })
})

test("an import accepts what SQLite stores, longer than the type of the column says", async () => {
  await withFile(setup, async (connection) => {
    const snapshot = await catalogs.snapshot(connection)
    const { columns } = findRelation(snapshot, "Notes", sqliteDialect)
    const checks = cellChecks(columns, connection.types, engine)
    const values = ["3", "longer than three", "1234.56", "1"]
    assert.deepEqual(
      checks.map((check, index) => check(values[index] ?? null)),
      [null, null, null, null],
    )
    await connection.execute("INSERT INTO Notes VALUES (3, 'longer than three', '1234.56', 1)", [])
  })
})
