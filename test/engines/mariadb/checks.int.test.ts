// Runs on MariaDB what every engine must do. `native.int.test.ts`, beside it, compiles this file and
// runs it again as a native executable.
import { auditOf, mariadbServer } from "../../../scripts/mysql.ts"
import { createDatabaseOn } from "../../helpers/db.ts"
import { checkEngine } from "../checks.ts"
import { wholeDriver, wholeEngine } from "../mysql/whole-engine.ts"

const database = createDatabaseOn(mariadbServer)
const events = `${auditOf(database.name)}.events`

checkEngine({
  engine: wholeEngine(true),
  driver: wholeDriver(true),
  database,
  schema: database.name,
  events: { schema: auditOf(database.name), name: "events" },
  slow: `SELECT count(*) FROM ${events} AS a, ${events} AS b WHERE a.id + b.id > 0`,
  writes: [
    "REPLACE INTO notes VALUES (1, 'other', 1)",
    "TRUNCATE notes",
    "RENAME TABLE notes TO other",
    "/*M!100000 DELETE FROM notes */",
    "INSERT INTO notes VALUES (4, 'four', 4) RETURNING id",
    "SET SESSION TRANSACTION READ WRITE",
    "START TRANSACTION READ WRITE",
    "SET STATEMENT tx_read_only = 0 FOR DELETE FROM notes",
  ],
})
