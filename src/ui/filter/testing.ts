// The functions of a filter, with what PostgreSQL gives them: the tests of this folder share it.
import { defaultEngineId, type Field, findEngine, type TypeDefinition } from "../../core/index.ts"
import { engines } from "../../engines/index.ts"
import { postgresqlDialect } from "../../engines/postgresql/dialect.ts"
import type { Sort } from "../../sql/rewrite.ts"
import * as chips from "./chips.ts"
import * as conditions from "./conditions.ts"

const { types: typesOf } = findEngine(engines, defaultEngineId)

/** `filterColumns` for a result of PostgreSQL. */
export function filterColumns(
  fields: readonly Field[],
  types: readonly TypeDefinition[],
): readonly conditions.FilterColumn[] {
  return conditions.filterColumns(fields, typesOf(types))
}

/** `unknownColumn` for a result of PostgreSQL. */
export function unknownColumn(name: string): conditions.FilterColumn {
  return conditions.unknownColumn(name, typesOf([]))
}

/** The conditions of a statement of PostgreSQL, then its sorts. */
export function chipsOf(sql: string, sorts: readonly Sort[]): readonly chips.Chip[] {
  return chips.chipsOf(sql, sorts, postgresqlDialect)
}

/** Makes the conditions of a statement of PostgreSQL those of the list. */
export function withConditions(
  sql: string,
  count: number,
  drafts: readonly conditions.DraftCondition[],
): string {
  return conditions.withConditions(sql, count, drafts, postgresqlDialect)
}
