import { postgresqlDialect } from "../../engines/postgresql/dialect.ts"
import * as script from "./script.ts"

/** Reads the lines of statements of PostgreSQL. */
export class ScriptLines extends script.ScriptLines {
  constructor(statements: readonly string[]) {
    super(statements, postgresqlDialect)
  }
}
