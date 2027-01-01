// The rows of a server of MySQL.
import type { CatalogService, DataService } from "../../core/index.ts"
import { mysqlChanges } from "./changes.ts"
import { createData } from "./create-data.ts"
import { mysqlTypes } from "./types.ts"

/** Creates the service that reads and writes rows, for connections to MySQL. */
export function createDataService(catalog: CatalogService): DataService {
  return createData(mysqlChanges, mysqlTypes, catalog)
}
