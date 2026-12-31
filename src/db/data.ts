// Reads and writes the rows of a real server.
import type { ApplyOptions, ApplyResult, Change } from "../core/change.ts"
import type { Connection } from "../core/connection.ts"
import type { DataSource, OpenOptions } from "../core/datasource.ts"
import type { Engine } from "../core/engine.ts"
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
 * @param engine that of the server.
 */
export function createDataService(catalog: CatalogService, engine: Engine): DataService {
  return new ServerData(catalog, engine)
}

class ServerData implements DataService {
  readonly #catalog: CatalogService
  readonly #engine: Engine

  constructor(catalog: CatalogService, engine: Engine) {
    this.#catalog = catalog
    this.#engine = engine
  }

  async open(
    connection: Connection,
    sql: string,
    params: readonly Value[] = [],
    options: OpenOptions = {},
  ): Promise<DataSource> {
    return openDataSource(connection, sql, this.#engine.dialect, params, options)
  }

  async apply(
    connection: Connection,
    changes: readonly Change[],
    options: ApplyOptions = {},
  ): Promise<ApplyResult> {
    const { catalog, signal, timeoutMs } = options
    if (connection.target.readOnly) {
      // Before the catalog is read: nothing has to be sent to refuse.
      throw new RefusedError("This profile is read-only. Nothing was written.")
    }
    if (catalog !== undefined) {
      return applyChanges(connection, changes, catalog, this.#engine, { signal, timeoutMs })
    }
    const { relations, foreignKeys } = await this.#catalog.snapshot(connection)
    return applyChanges(connection, changes, { relations, foreignKeys }, this.#engine, {
      signal,
      timeoutMs,
    })
  }

  async importRows(
    connection: Connection,
    rows: RowImport,
    options: ImportOptions = {},
  ): Promise<ImportResult> {
    return importRows(connection, rows, options)
  }
}
