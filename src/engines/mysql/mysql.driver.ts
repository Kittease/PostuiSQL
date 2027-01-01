// How to reach a server of MySQL. Its protocol is in `client/`.
import type { EngineDriver } from "../../core/index.ts"
import { createCatalogService } from "./catalog.ts"
import { createDriver } from "./create-driver.ts"
import { createDataService } from "./data.ts"
import { mysqlDialect } from "./dialect.ts"
import { mysqlEngine } from "./mysql.engine.ts"

/** Creates the driver of `mysqlEngine`. It opens no connection yet. */
export function createMysqlDriver(): EngineDriver {
  const catalog = createCatalogService()
  return createDriver({
    id: mysqlEngine.id,
    isMariaDb: false,
    dialect: mysqlDialect,
    catalog,
    data: createDataService(catalog),
  })
}
