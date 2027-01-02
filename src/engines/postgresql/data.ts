// The rows of a server of PostgreSQL: `src/db/data.ts` and what it uses, with their engine given.
import type {
  ApplyResult,
  CatalogService,
  Change,
  ChangeCatalog,
  Column,
  Connection,
  DataService,
  EnumType,
  RequestOptions,
  TypeDefinition,
} from "../../core/index.ts"
import * as apply from "../../db/apply.ts"
import * as shared from "../../db/data.ts"
import * as check from "../../db/import-check.ts"
import { importSource } from "./copy-import.ts"
import { openDataSource } from "./datasource.ts"
import { postgresqlEngine } from "./postgresql.engine.ts"

/** `createDataService` of `src/db`, for a server of PostgreSQL. */
export function createDataService(catalog: CatalogService): DataService {
  return shared.createDataService(
    catalog,
    postgresqlEngine,
    (connection, sql, params, options) => openDataSource(connection, sql, params, options),
    (connection, rows, options) => importSource(connection, rows, options),
  )
}

/** `applyChanges` of `src/db`, for a server of PostgreSQL. */
export function applyChanges(
  connection: Connection,
  changes: readonly Change[],
  catalog: ChangeCatalog,
  options: RequestOptions = {},
): Promise<ApplyResult> {
  return apply.applyChanges(connection, changes, catalog, postgresqlEngine, options)
}

/** `cellChecks` of `src/db`, for columns of PostgreSQL. */
export function cellChecks(
  columns: readonly Column[],
  types: readonly TypeDefinition[],
  enums: readonly EnumType[] = [],
): readonly check.CellCheck[] {
  return check.cellChecks(columns, types, postgresqlEngine, enums)
}
