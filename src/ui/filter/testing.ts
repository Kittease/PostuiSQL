// The columns of a filter, with the types of PostgreSQL: what the tests of this folder share.
import { defaultEngineId, type Field, findEngine, type TypeDefinition } from "../../core/index.ts"
import { engines } from "../../engines/index.ts"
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
