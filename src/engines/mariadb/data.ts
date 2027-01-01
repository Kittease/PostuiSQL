// The rows of a server of MariaDB.
import type { CatalogService, DataService } from "../../core/index.ts"
import { createData } from "../mysql/create-data.ts"
import { mariadbChanges } from "./changes.ts"
import { mariadbTypes } from "./types.ts"

/** Creates the service that reads and writes rows, for connections to MariaDB. */
export function createDataService(catalog: CatalogService): DataService {
  return createData(mariadbChanges, mariadbTypes, catalog)
}
