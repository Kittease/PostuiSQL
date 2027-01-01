// Runs on PostgreSQL what every engine must do. `native.int.test.ts`, beside it, compiles this file
// and runs it again as a native executable.
import { databaseUrl, postgresqlServer } from "../../../scripts/database.ts"
import { createPostgresqlDriver } from "../../../src/engines/postgresql/postgresql.driver.ts"
import { postgresqlEngine } from "../../../src/engines/postgresql/postgresql.engine.ts"
import { createDatabaseOn } from "../../helpers/db.ts"
import { checkAdmin } from "../admin-checks.ts"
import { checkEngine, type EngineUnderTest } from "../checks.ts"
import { checkSizesCommand } from "../sizes-checks.ts"

const database = createDatabaseOn(postgresqlServer)
database.run(
  "CREATE FUNCTION forget() RETURNS void LANGUAGE plpgsql AS 'BEGIN DELETE FROM notes; END'",
)

const subject: EngineUnderTest = {
  engine: postgresqlEngine,
  driver: createPostgresqlDriver({ warn: (message) => console.log(message) }),
  database,
  schema: "public",
  events: { schema: "audit", name: "events" },
  slow: "SELECT pg_sleep(60)",
  writes: [
    "TRUNCATE notes",
    "WITH gone AS (DELETE FROM notes RETURNING *) SELECT * FROM gone",
    "SELECT forget()",
    "DO $$ BEGIN DELETE FROM notes; END $$",
    "SET default_transaction_read_only = off",
    "SET SESSION CHARACTERISTICS AS TRANSACTION READ WRITE",
    "BEGIN READ WRITE",
  ],
}
checkEngine(subject)
checkAdmin(subject, {
  readerUrl: databaseUrl(database.name, "readonly"),
  database: database.name,
})
checkSizesCommand(subject, database.name)
