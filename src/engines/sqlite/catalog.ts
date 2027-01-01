// The catalog of a SQLite file: `src/db/catalog.ts`, with its queries given.
import type { CatalogService } from "../../core/index.ts"
import * as shared from "../../db/catalog.ts"
import { readDatabases, readDdl, readDetail, readSnapshot } from "./catalog-queries.ts"

/** `createCatalogService` of `src/db`, for SQLite. Its connections must be those of this engine. */
export function createCatalogService(): CatalogService {
  return shared.createCatalogService({
    databases: readDatabases,
    snapshot: readSnapshot,
    detail: readDetail,
    ddl: readDdl,
  })
}
