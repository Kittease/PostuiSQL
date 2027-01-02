// How to reach a server of PostgreSQL. Its protocol is in `src/pg`.
import type { DriverOptions, EngineDriver } from "../../core/index.ts"
import { createConnectionService } from "../../pg/service.ts"
import { createBackupService } from "./backup.ts"
import { createCatalogService } from "./catalog.ts"
import { createDataService } from "./data.ts"
import { findPassword, systemPasswordPlaces } from "./passwords.ts"
import { postgresqlEngine } from "./postgresql.engine.ts"

/** Creates the driver of `postgresqlEngine`. It opens no connection and reads no file yet. */
export function createPostgresqlDriver({ warn }: DriverOptions): EngineDriver {
  const catalog = createCatalogService()
  const places = systemPasswordPlaces(warn)
  return {
    id: postgresqlEngine.id,
    connections: createConnectionService(),
    catalog,
    data: createDataService(catalog),
    backups: createBackupService(),
    findPassword: (target) => findPassword(target, places),
  }
}
