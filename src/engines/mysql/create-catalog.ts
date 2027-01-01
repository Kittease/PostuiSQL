// The catalog of a server of MySQL or MariaDB: `src/db/catalog.ts`, with its queries given.
import { type CatalogService, RefusedError } from "../../core/index.ts"
import * as shared from "../../db/catalog.ts"
import { readDdl, readDetail } from "./catalog-detail.ts"
import { readSnapshot } from "./catalog-snapshot.ts"
import type { CatalogSource } from "./catalog-texts.ts"

/** `createCatalogService` of `src/db`, for one of the two servers. */
export function createCatalog(source: CatalogSource): CatalogService {
  return shared.createCatalogService({
    databases: readDatabases,
    snapshot: (connection) => readSnapshot(connection, source),
    detail: (connection, relation) => readDetail(connection, relation, source),
    ddl: (connection, relation) => readDdl(connection, relation, source),
  })
}

/** Always rejects: one connection reaches every database. */
async function readDatabases(): Promise<readonly string[]> {
  throw new RefusedError(
    "The databases of this server are the schemas that are listed here. Write the name of a database before that of its table, such as shop.orders.",
  )
}
