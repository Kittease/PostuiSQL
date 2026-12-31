import { postgresqlDialect } from "../../engines/postgresql/dialect.ts"
import * as entries from "./entries.ts"

/** Whether a statement of PostgreSQL seems to hold a password. */
export function hasPassword(sql: string): boolean {
  return entries.hasPassword(sql, postgresqlDialect)
}
