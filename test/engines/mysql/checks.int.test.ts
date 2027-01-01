// Runs on MySQL what every engine must do. `native.int.test.ts`, beside it, compiles this file and runs
// it again as a native executable.
import { auditOf, mysqlServer } from "../../../scripts/mysql.ts"
import { createMysqlDriver } from "../../../src/engines/mysql/mysql.driver.ts"
import { mysqlEngine } from "../../../src/engines/mysql/mysql.engine.ts"
import { createDatabaseOn } from "../../helpers/db.ts"
import { checkEngine } from "../checks.ts"

const database = createDatabaseOn(mysqlServer)
const events = `${auditOf(database.name)}.events`

checkEngine({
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
})
