// The rows of a server of PostgreSQL: `src/db/data.ts` and what it uses, with their engine given.
import type {
  ApplyResult,
  CatalogService,
  Change,
  ChangeCatalog,
  Connection,
  DataService,
  RequestOptions,
} from "../../core/index.ts"
import * as apply from "../../db/apply.ts"
import * as shared from "../../db/data.ts"
import { postgresqlEngine } from "./postgresql.engine.ts"

/** `createDataService` of `src/db`, for a server of PostgreSQL. */
export function createDataService(catalog: CatalogService): DataService {
  return shared.createDataService(catalog, postgresqlEngine)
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
