// The rows of a server of PostgreSQL: `src/db/data.ts`, with its dialect given.
import type { CatalogService, DataService } from "../../core/index.ts"
import * as shared from "../../db/data.ts"
import { postgresqlDialect } from "./dialect.ts"

/** `createDataService` of `src/db`, for a server of PostgreSQL. */
export function createDataService(catalog: CatalogService): DataService {
  return shared.createDataService(catalog, postgresqlDialect)
}
