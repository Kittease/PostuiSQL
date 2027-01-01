// Runs on MySQL what every engine must do. `native.int.test.ts`, beside it, compiles this file and runs
// it again as a native executable.
import { auditOf, mysqlServer } from "../../../scripts/mysql.ts"
import { createMysqlDriver } from "../../../src/engines/mysql/mysql.driver.ts"
import { mysqlEngine } from "../../../src/engines/mysql/mysql.engine.ts"
import { createDatabaseOn } from "../../helpers/db.ts"
import { checkAdmin } from "../admin-checks.ts"
import { checkEngine, type EngineUnderTest } from "../checks.ts"
import { checkSizesCommand } from "../sizes-checks.ts"

const database = createDatabaseOn(mysqlServer)
const events = `${auditOf(database.name)}.events`

const subject: EngineUnderTest = {
  engine: mysqlEngine,
  driver: createMysqlDriver(),
  database,
  schema: database.name,
  events: { schema: auditOf(database.name), name: "events" },
  slow: `SELECT count(*) FROM ${events} AS a, ${events} AS b WHERE a.id + b.id > 0`,
  writes: [
    "REPLACE INTO notes VALUES (1, 'other', 1)",
    "TRUNCATE notes",
    "RENAME TABLE notes TO other",
    "/*!50000 DELETE FROM notes */",
    "WITH one AS (SELECT 1) DELETE FROM notes",
    "SET SESSION TRANSACTION READ WRITE",
    "START TRANSACTION READ WRITE",
  ],
}
checkEngine(subject)
// The sizes are those of the statistics, which the server counts when it finds the time.
database.run(`ANALYZE TABLE ${events}`)
checkAdmin(subject, {
  readerUrl: database.url.replace("postuisql:postuisql@", "readonly:readonly@"),
  database: auditOf(database.name),
})
checkSizesCommand(subject, auditOf(database.name))
