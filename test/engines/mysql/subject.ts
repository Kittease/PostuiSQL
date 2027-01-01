// A connection to the servers of a test, which only know `root`, with the engine that reads them. It
// also runs as a native executable.
import type { CatalogService, Connection, Engine } from "../../../src/core/index.ts"
import { createCatalogService as createMariadbCatalog } from "../../../src/engines/mariadb/catalog.ts"
import { mariadbChanges } from "../../../src/engines/mariadb/changes.ts"
import { mariadbEngine } from "../../../src/engines/mariadb/mariadb.engine.ts"
import { type Apply, createApply } from "../../../src/engines/mysql/apply.ts"
import { createCatalogService as createMysqlCatalog } from "../../../src/engines/mysql/catalog.ts"
import { mysqlChanges } from "../../../src/engines/mysql/changes.ts"
import { openConnection } from "../../../src/engines/mysql/client/connection.ts"
import { mysqlEngine } from "../../../src/engines/mysql/mysql.engine.ts"
import { type LoginServer, rootPassword } from "../../helpers/login-servers.ts"

/** The engine of a server. */
export function engineFor(isMariaDb: boolean): Engine {
  return isMariaDb ? mariadbEngine : mysqlEngine
}

/** A connection to a server, with what reads and writes its rows. */
export interface Subject {
  readonly server: LoginServer
  readonly engine: Engine
  readonly catalog: CatalogService
  readonly apply: Apply
  readonly connection: Connection
}

/** Connects as `root` to the database `shop` of a server, and closes the connection after `use`. */
export async function withSubject(
  server: LoginServer,
  use: (subject: Subject) => Promise<void>,
  readOnly = false,
): Promise<void> {
  const { isMariaDb } = server.version
  const changes = isMariaDb ? mariadbChanges : mysqlChanges
  const catalog = isMariaDb ? createMariadbCatalog() : createMysqlCatalog()
  const connection = await openConnection(
    {
      host: "localhost",
      port: server.port,
      database: "shop",
      user: "root",
      sslMode: "require",
      sslRootCert: null,
      readOnly,
    },
    rootPassword,
    { dialect: changes.dialect, isMariaDb, allowCleartextPassword: true, timeoutMs: 120_000 },
  )
  try {
    const engine = engineFor(isMariaDb)
    await use({ server, engine, catalog, apply: createApply(changes, catalog), connection })
  } finally {
    await connection.close()
  }
}
