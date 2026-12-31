// What can be edited in the rows of PostgreSQL: `src/db/editability.ts`, with its engine given.
import type { CatalogSnapshot, Field } from "../../core/index.ts"
import * as shared from "../../db/editability.ts"
import { postgresqlEngine } from "./postgresql.engine.ts"

/** `analyzeEditability` of `src/db`, for a result of PostgreSQL. */
export function analyzeEditability(
  fields: readonly Field[],
  sql: string,
  catalog: CatalogSnapshot,
): shared.Editability {
  return shared.analyzeEditability(fields, sql, catalog, postgresqlEngine)
}

/** `rowKeyOf` of `src/db`, for a result of PostgreSQL. */
export function rowKeyOf(
  fields: readonly Field[],
  sql: string,
  catalog: CatalogSnapshot,
): number[] {
  return shared.rowKeyOf(fields, sql, catalog, postgresqlEngine)
}
