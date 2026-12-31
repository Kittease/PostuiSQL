// The catalog of a server of PostgreSQL: `src/db/catalog.ts`, with its queries given.
import type { CatalogService } from "../../core/index.ts"
import * as shared from "../../db/catalog.ts"
import { readDatabases, readDetail, readSnapshot } from "./catalog-queries.ts"
import { readDdl } from "./ddl.ts"

/** `createCatalogService` of `src/db`, for a server of PostgreSQL. */
export function createCatalogService(): CatalogService {
  return shared.createCatalogService({
    databases: readDatabases,
    snapshot: readSnapshot,
    detail: readDetail,
    ddl: readDdl,
  })
}
