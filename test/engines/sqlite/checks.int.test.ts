// Runs on SQLite what every engine must do. `native.int.test.ts`, beside it, compiles this file and
// runs it again as a native executable.

import assert from "node:assert/strict"
import { existsSync } from "node:fs"
import { after, test } from "node:test"
import { fileOf, sqliteServer } from "../../../scripts/sqlite.ts"
import { createSqliteDriver } from "../../../src/engines/sqlite/sqlite.driver.ts"
import { sqliteEngine } from "../../../src/engines/sqlite/sqlite.engine.ts"
import { createDatabaseOn } from "../../helpers/db.ts"
import { slowQuery } from "../../helpers/sqlite.ts"
import { checkAdmin } from "../admin-checks.ts"
import { checkEngine, type EngineUnderTest } from "../checks.ts"
import { checkSizesCommand } from "../sizes-checks.ts"

const database = createDatabaseOn(sqliteServer)
/** A file that only a write could create. */
const written = `${database.name}_written`
after(() => sqliteServer.drop(written))

const subject: EngineUnderTest = {
  engine: sqliteEngine,
  driver: createSqliteDriver(),
  database,
  schema: "main",
  events: { schema: "main", name: "events" },
  slow: slowQuery,
  writes: [
    "REPLACE INTO notes VALUES (1, 'other', 1)",
    "WITH one AS (SELECT 1) DELETE FROM notes",
    "INSERT INTO notes VALUES (4, 'four', 4) RETURNING id",
    "ALTER TABLE notes RENAME TO other",
    "PRAGMA user_version = 3",
    `ATTACH '${fileOf(written)}' AS other`,
    `VACUUM INTO '${fileOf(written)}'`,
    "VACUUM",
  ],
}
checkEngine(subject)
checkAdmin(subject, { readerUrl: null, database: `${database.name}.db` })
checkSizesCommand(subject, `${database.name}.db`)

test("a read-only connection wrote no other file", () => {
  assert.equal(existsSync(fileOf(written)), false)
})
