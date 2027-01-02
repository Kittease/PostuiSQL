// Reads and writes the rows of a real server. How a statement is run is given by the engine.
import type { ApplyOptions, ApplyResult, Change } from "../core/change.ts"
import type { Connection } from "../core/connection.ts"
import type { DataSource, OpenOptions } from "../core/datasource.ts"
import type { Engine } from "../core/engine.ts"
import { RefusedError } from "../core/errors.ts"
import {
  type ImportOptions,
  type ImportResult,
  type RowImport,
  type SourceImport,
  sourceOfRows,
} from "../core/import.ts"
import type { Value } from "../core/result.ts"
import type { CatalogService, DataService } from "../core/services.ts"
import type { StructureOptions, StructurePlan, StructureResult } from "../core/structure.ts"
import { applyChanges } from "./apply.ts"
import { changeStructure } from "./structure.ts"

/** Runs a statement, as `DataService.open` describes. */
export type OpenStatement = (
  connection: Connection,
  sql: string,
  params: readonly Value[],
  options: OpenOptions,
) => Promise<DataSource>

/** Adds the rows of a source to a table, as `DataService.importSource` describes. */
export type ImportSource = (
  connection: Connection,
  rows: SourceImport,
  options: ImportOptions,
) => Promise<ImportResult>

/**
 * Creates the service that reads and writes rows.
 *
 * @param catalog tells the columns and foreign keys of the tables that change.
 * @param engine that of the server.
 * @param open how it runs a statement and reads its rows.
 * @param importSource how it takes the rows of an import.
 */
export function createDataService(
  catalog: CatalogService,
  engine: Engine,
  open: OpenStatement,
  importSource: ImportSource,
): DataService {
  return new ServerData(catalog, engine, open, importSource)
}

class ServerData implements DataService {
  readonly #catalog: CatalogService
  readonly #engine: Engine
  readonly #open: OpenStatement
  readonly #import: ImportSource

  constructor(
    catalog: CatalogService,
    engine: Engine,
    open: OpenStatement,
    importSource: ImportSource,
  ) {
    this.#catalog = catalog
    this.#engine = engine
    this.#open = open
    this.#import = importSource
  }

  async open(
    connection: Connection,
    sql: string,
    params: readonly Value[] = [],
    options: OpenOptions = {},
  ): Promise<DataSource> {
    return this.#open(connection, sql, params, options)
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
    { relation, columns, rows }: RowImport,
    options: ImportOptions = {},
  ): Promise<ImportResult> {
    return this.#import(connection, { relation, columns, source: sourceOfRows(rows) }, options)
  }

  async importSource(
    connection: Connection,
    rows: SourceImport,
    options: ImportOptions = {},
  ): Promise<ImportResult> {
    return this.#import(connection, rows, options)
  }

  async changeStructure(
    connection: Connection,
    plan: StructurePlan,
    options: StructureOptions = {},
  ): Promise<StructureResult> {
    return changeStructure(connection, plan, options)
  }
}
