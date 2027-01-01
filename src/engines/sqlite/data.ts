// Reads and writes the rows of a SQLite file.
import { type DataService, RefusedError } from "../../core/index.ts"
import { openDataSource } from "./datasource.ts"
import { importRows } from "./import.ts"

/** Creates the service that reads and writes rows. Its connections must be those of this engine. */
export function createDataService(): DataService {
  return {
    open: (connection, sql, params, options) => openDataSource(connection, sql, params, options),
    apply: async () => {
      // TSQL-185 writes the change queue.
      throw new RefusedError("The changes of a SQLite file cannot be applied yet.")
    },
    importRows: (connection, rows, options) => importRows(connection, rows, options),
  }
}
