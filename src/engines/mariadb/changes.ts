// The SQL of the change queue for MariaDB.
import { createChanges } from "../mysql/create-changes.ts"
import { mariadbDialect } from "./dialect.ts"

/** What writes the change queue in the SQL of MariaDB. */
export const mariadbChanges = createChanges(mariadbDialect)
