// Reads and writes the rows of a SQLite file.
import {
  type ApplyOptions,
  type ApplyResult,
  type CatalogService,
  type Change,
  type Connection,
  type DataService,
  RefusedError,
  rowsOfSource,
} from "../../core/index.ts"
import { changeStructure } from "../../db/structure.ts"
import { applyChanges } from "./apply.ts"
import { openDataSource } from "./datasource.ts"
import { importRows } from "./import.ts"

/**
 * Creates the service that reads and writes rows. Its connections must be those of this engine.
 *
 * @param catalog tells the columns and foreign keys of the tables that change.
 */
export function createDataService(catalog: CatalogService): DataService {
  return {
    open: (connection, sql, params, options) => openDataSource(connection, sql, params, options),
    apply: (connection, changes, options) => applyQueue(catalog, connection, changes, options),
    importRows: (connection, rows, options) => importRows(connection, rows, options),
    changeStructure: (connection, plan, options) => changeStructure(connection, plan, options),
    importSource: async (connection, { relation, columns, source }, options) => {
      const rows = await rowsOfSource(source)
      return importRows(connection, { relation, columns, rows }, options)
    },
  }
}

/** Writes the queue with the catalog that the user reviewed it with, or the one there is now. */
async function applyQueue(
  service: CatalogService,
  connection: Connection,
  changes: readonly Change[],
  { catalog, signal, timeoutMs }: ApplyOptions = {},
): Promise<ApplyResult> {
  if (connection.target.readOnly) {
    // Before the catalog is read: nothing has to be sent to refuse.
    throw new RefusedError("This profile is read-only. Nothing was written.")
  }
  if (catalog !== undefined) {
    return applyChanges(connection, changes, catalog, { signal, timeoutMs })
  }
  const { relations, foreignKeys } = await service.snapshot(connection)
  return applyChanges(connection, changes, { relations, foreignKeys }, { signal, timeoutMs })
}
