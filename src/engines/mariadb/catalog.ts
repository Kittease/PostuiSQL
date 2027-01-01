// The catalog of a server of MariaDB, which has nearly the same `information_schema` as MySQL.
import type { CatalogService } from "../../core/index.ts"
import { createCatalog } from "../mysql/create-catalog.ts"
import { mariadbDialect } from "./dialect.ts"

/** Creates the service that reads the catalog of MariaDB. */
export function createCatalogService(): CatalogService {
  return createCatalog({ dialect: mariadbDialect, isMariaDb: true })
}
