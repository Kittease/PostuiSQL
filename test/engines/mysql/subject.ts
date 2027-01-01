// MySQL and MariaDB as the rest of the program sees them, for the tests that need a whole engine
// before these are registered. It also runs as a native executable.
import { inventedProfile } from "../../../src/core/fakes/profile-rules.ts"
import type { CatalogService, Connection, Engine } from "../../../src/core/index.ts"
import { createCatalogService as createMariadbCatalog } from "../../../src/engines/mariadb/catalog.ts"
import { mariadbChanges } from "../../../src/engines/mariadb/changes.ts"
import { mariadbTypes } from "../../../src/engines/mariadb/types.ts"
import { type Apply, createApply } from "../../../src/engines/mysql/apply.ts"
import { createCatalogService as createMysqlCatalog } from "../../../src/engines/mysql/catalog.ts"
import { mysqlChanges } from "../../../src/engines/mysql/changes.ts"
import { openConnection } from "../../../src/engines/mysql/client/connection.ts"
import { mysqlTypes } from "../../../src/engines/mysql/types.ts"
import { type LoginServer, rootPassword } from "../../helpers/login-servers.ts"

/** An engine with what the tests need of it. It reads no plan and no URL of its own. */
export function engineFor(isMariaDb: boolean): Engine {
  const { dialect, buildChangeSet, buildComparison } = isMariaDb ? mariadbChanges : mysqlChanges
  return {
    id: isMariaDb ? "mariadb" : "mysql",
    name: isMariaDb ? "MariaDB" : "MySQL",
    capabilities: {
      schemas: true,
      databases: false,
      readOnly: true,
      explain: "plan",
      enforcesSizes: true,
    },
    profile: inventedProfile,
    types: () => (isMariaDb ? mariadbTypes() : mysqlTypes()),
    dialect,
    describeServer: ({ version }) => version,
    rowSecurity: null,
    buildChanges: (changes, catalog) => buildChangeSet(changes, catalog),
    buildComparison: (statement, catalog) => buildComparison(statement, catalog),
    readPlan: () => Promise.reject(new Error("These tests read no plan.")),
  }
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
    { dialect: changes.dialect, allowCleartextPassword: true, timeoutMs: 120_000 },
  )
  try {
    const engine = engineFor(isMariaDb)
    await use({ server, engine, catalog, apply: createApply(changes, catalog), connection })
  } finally {
    await connection.close()
  }
}
