// How to reach a server of PostgreSQL. Its protocol is in `src/pg`.
import type { EngineDriver } from "../../core/index.ts"
import { createConnectionService } from "../../pg/service.ts"
import { createCatalogService } from "./catalog.ts"
import { createDataService } from "./data.ts"
import { postgresqlEngine } from "./postgresql.engine.ts"

/** Creates the driver of `postgresqlEngine`. It opens no connection yet. */
export function createPostgresqlDriver(): EngineDriver {
  const catalog = createCatalogService()
  return {
    id: postgresqlEngine.id,
    connections: createConnectionService(),
    catalog,
    data: createDataService(catalog),
  }
}
