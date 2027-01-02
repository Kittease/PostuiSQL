// Reads and writes the rows of MySQL and MariaDB, which only differ by their dialect and their types.
import {
  type CatalogService,
  type DataService,
  rowsOfSource,
  type TypeRegistry,
} from "../../core/index.ts"
import { changeStructure } from "../../db/structure.ts"
import { createApply } from "./apply.ts"
import type { ChangeSql } from "./create-changes.ts"
import { openDataSource } from "./datasource.ts"
import { createImport } from "./import.ts"

/**
 * Creates the service that reads and writes rows. Its connections must be those of this engine.
 *
 * @param changeSql writes the statements of the change queue, in the dialect of the server.
 * @param types gives the types of the server.
 * @param catalog tells the columns and foreign keys of the tables that change.
 */
export function createData(
  changeSql: ChangeSql,
  types: () => TypeRegistry,
  catalog: CatalogService,
): DataService {
  const { dialect } = changeSql
  const apply = createApply(changeSql, catalog)
  const importRows = createImport(dialect, types)
  return {
    open: (connection, sql, params = [], options = {}) =>
      openDataSource(connection, sql, params, options, dialect),
    apply: (connection, changes, options) => apply(connection, changes, options),
    importRows: (connection, rows, options) => importRows(connection, rows, options),
    changeStructure: (connection, plan, options) => changeStructure(connection, plan, options),
    importSource: async (connection, { relation, columns, source }, options) => {
      const rows = await rowsOfSource(source)
      return importRows(connection, { relation, columns, rows }, options)
    },
  }
}
