// Reads and writes the rows of a real server. How a statement is run is given by the engine.
import type { ApplyOptions, ApplyResult, Change } from "../core/change.ts"
import type { Connection } from "../core/connection.ts"
import type { DataSource, OpenOptions } from "../core/datasource.ts"
import type { Engine } from "../core/engine.ts"
import { RefusedError } from "../core/errors.ts"
import type { ImportOptions, ImportResult, RowImport } from "../core/import.ts"
import type { Value } from "../core/result.ts"
import type { CatalogService, DataService } from "../core/services.ts"
import type { StructureOptions, StructurePlan, StructureResult } from "../core/structure.ts"
import { applyChanges } from "./apply.ts"
import { type ImportRules, importRows } from "./import.ts"
import { changeStructure } from "./structure.ts"

/** Runs a statement, as `DataService.open` describes. */
export type OpenStatement = (
  connection: Connection,
  sql: string,
  params: readonly Value[],
  options: OpenOptions,
) => Promise<DataSource>

/**
 * Creates the service that reads and writes rows.
 *
 * @param catalog tells the columns and foreign keys of the tables that change.
 * @param engine that of the server.
 * @param rules what an import has to know about it.
 * @param open how it runs a statement and reads its rows.
 */
export function createDataService(
  catalog: CatalogService,
  engine: Engine,
  rules: ImportRules,
  open: OpenStatement,
): DataService {
  return new ServerData(catalog, engine, rules, open)
}

class ServerData implements DataService {
  readonly #catalog: CatalogService
  readonly #engine: Engine
  readonly #rules: ImportRules
  readonly #open: OpenStatement

  constructor(catalog: CatalogService, engine: Engine, rules: ImportRules, open: OpenStatement) {
    this.#catalog = catalog
    this.#engine = engine
    this.#rules = rules
    this.#open = open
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
    rows: RowImport,
    options: ImportOptions = {},
  ): Promise<ImportResult> {
    return importRows(connection, rows, this.#engine, this.#rules, options)
  }

  async changeStructure(
    connection: Connection,
    plan: StructurePlan,
    options: StructureOptions = {},
  ): Promise<StructureResult> {
    return changeStructure(connection, plan, options)
  }
}
