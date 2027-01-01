// How to reach a server of MariaDB, whose protocol is that of MySQL.
import type { EngineDriver } from "../../core/index.ts"
import { createDriver } from "../mysql/create-driver.ts"
import { createCatalogService } from "./catalog.ts"
import { createDataService } from "./data.ts"
import { mariadbDialect } from "./dialect.ts"
import { mariadbEngine } from "./mariadb.engine.ts"

/** Creates the driver of `mariadbEngine`. It opens no connection yet. */
export function createMariadbDriver(): EngineDriver {
  const catalog = createCatalogService()
  return createDriver({
    id: mariadbEngine.id,
    isMariaDb: true,
    dialect: mariadbDialect,
    catalog,
    data: createDataService(catalog),
  })
}
