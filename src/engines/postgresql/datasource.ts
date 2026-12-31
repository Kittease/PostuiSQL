// Runs a statement of PostgreSQL: `src/db/datasource.ts`, with its dialect given.
import type { Connection, DataSource, OpenOptions, Value } from "../../core/index.ts"
import * as shared from "../../db/datasource.ts"
import { WindowCache } from "../../db/window-cache.ts"
import { postgresqlDialect } from "./dialect.ts"

/** `openDataSource` of `src/db`, for a statement of PostgreSQL. */
export function openDataSource(
  connection: Connection,
  sql: string,
  params: readonly Value[] = [],
  options: OpenOptions = {},
  cache: WindowCache = new WindowCache(),
): Promise<DataSource> {
  return shared.openDataSource(connection, sql, postgresqlDialect, params, options, cache)
}
