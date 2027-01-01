// The SQL of the change queue for MySQL.
import { createChanges } from "./create-changes.ts"
import { mysqlDialect } from "./dialect.ts"

/** What writes the change queue in the SQL of MySQL. */
export const mysqlChanges = createChanges(mysqlDialect)
