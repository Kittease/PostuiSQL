// Reads and writes the rows of a real server.
import type { ApplyResult, Change } from "../core/change.ts"
import type { Connection, RequestOptions } from "../core/connection.ts"
import type { DataSource, OpenOptions } from "../core/datasource.ts"
import { RefusedError } from "../core/errors.ts"
import type { ImportOptions, ImportResult, RowImport } from "../core/import.ts"
import type { Value } from "../core/result.ts"
import type { CatalogService, DataService } from "../core/services.ts"
import { applyChanges } from "./apply.ts"
import { openDataSource } from "./datasource.ts"
import { importRows } from "./import.ts"

/**
 * Creates the service that reads and writes rows.
 *
 * @param catalog tells the columns and foreign keys of the tables that change.
 */
export function createDataService(catalog: CatalogService): DataService {
  return new ServerData(catalog)
}

class ServerData implements DataService {
  readonly #catalog: CatalogService

  constructor(catalog: CatalogService) {
    this.#catalog = catalog
  }

  async open(
    connection: Connection,
    sql: string,
    params: readonly Value[] = [],
    options: OpenOptions = {},
  ): Promise<DataSource> {
    return openDataSource(connection, sql, params, options)
  }

  async apply(
    connection: Connection,
    changes: readonly Change[],
    options: RequestOptions = {},
  ): Promise<ApplyResult> {
    if (connection.target.readOnly) {
      // Before the catalog is read: nothing has to be sent to refuse.
      throw new RefusedError("This profile is read-only. Nothing was written.")
    }
    const { relations, foreignKeys } = await this.#catalog.snapshot(connection)
    return applyChanges(connection, changes, { relations, foreignKeys }, options)
  }

  async importRows(
    connection: Connection,
    rows: RowImport,
    options: ImportOptions = {},
  ): Promise<ImportResult> {
    return importRows(connection, rows, options)
  }
}
