// Follows the foreign keys of PostgreSQL: `src/db/linked-rows.ts`, with its dialect given.
import type { Value } from "../../core/index.ts"
import * as shared from "../../db/linked-rows.ts"
import { postgresqlDialect } from "./dialect.ts"

/** `linksFrom` of `src/db`, for a result of PostgreSQL. */
export function linksFrom(shape: shared.ResultShape, at: number): readonly shared.Link[] {
  return shared.linksFrom(shape, at, postgresqlDialect)
}

/** `linksTo` of `src/db`, for a result of PostgreSQL. */
export function linksTo(shape: shared.ResultShape, at: number): shared.ReferencedTable | null {
  return shared.linksTo(shape, at, postgresqlDialect)
}

/** `linkedRowsSql` of `src/db`, for a table of PostgreSQL. */
export function linkedRowsSql(link: shared.Link, values: readonly Value[]): string {
  return shared.linkedRowsSql(link, values, postgresqlDialect)
}
