// The catalog of a server of MySQL.
import type { CatalogService } from "../../core/index.ts"
import { createCatalog } from "./create-catalog.ts"
import { mysqlDialect } from "./dialect.ts"

/** Creates the service that reads the catalog of MySQL. */
export function createCatalogService(): CatalogService {
  return createCatalog({ dialect: mysqlDialect, isMariaDb: false })
}
