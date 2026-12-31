// The plans of PostgreSQL: `src/db/explain.ts` and `src/db/explain-run.ts`, with their dialect given.
import type { Connection } from "../../core/index.ts"
import * as shared from "../../db/explain.ts"
import * as run from "../../db/explain-run.ts"
import { postgresqlDialect } from "./dialect.ts"

/** `explainCommands` of `src/db`, for a statement of PostgreSQL. */
export function explainCommands(
  sql: string,
  options: shared.ExplainOptions,
): shared.ExplainCommands {
  return shared.explainCommands(sql, options, postgresqlDialect)
}

/** `readPlan` of `src/db`, for a statement of PostgreSQL. */
export function readPlan(
  connection: Connection,
  sql: string,
  options: run.ReadPlanOptions,
): Promise<run.ReadPlan> {
  return run.readPlan(connection, sql, options, postgresqlDialect)
}

/** `positionInStatement` of `src/db`, for a statement of PostgreSQL. */
export function positionInStatement(
  sql: string,
  position: number,
  analyze: boolean,
): number | null {
  return run.positionInStatement(sql, position, analyze, postgresqlDialect)
}
