import { postgresqlDialect } from "../../engines/postgresql/dialect.ts"
import * as password from "../../sql/password.ts"

/** Whether a statement of PostgreSQL seems to hold a password. */
export function hasPassword(sql: string): boolean {
  return password.hasPassword(sql, postgresqlDialect)
}
