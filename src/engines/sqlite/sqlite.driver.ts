// How to open a SQLite file. Each connection has a process of its own, started by `connect`.
import type { EngineDriver } from "../../core/index.ts"
import { createCatalogService } from "./catalog.ts"
import { createDataService } from "./data.ts"
import { createConnectionService } from "./service.ts"
import { sqliteEngine } from "./sqlite.engine.ts"

/** Creates the driver of `sqliteEngine`. It starts no process and opens no file yet. */
export function createSqliteDriver(): EngineDriver {
  const catalog = createCatalogService()
  return {
    id: sqliteEngine.id,
    connections: createConnectionService(),
    catalog,
    data: createDataService(catalog),
    // A file has none.
    findPassword: async () => null,
  }
}
