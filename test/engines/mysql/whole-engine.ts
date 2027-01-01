// MySQL and MariaDB with their drivers, put together for the checks that every engine passes: the
// program does not register them yet. TSQL-199 replaces this file by their real engine and driver.

import type { Connection } from "../../../src/core/connection.ts"
import { inventedProfile } from "../../../src/core/fakes/profile-rules.ts"
import type {
  ConnectionService,
  Engine,
  EngineDriver,
  ProfileRules,
  ReadPlan,
  ReadPlanOptions,
  UnsavedServer,
} from "../../../src/core/index.ts"
import { Secret } from "../../../src/core/secret.ts"
import { createCatalogService as createMariadbCatalog } from "../../../src/engines/mariadb/catalog.ts"
import { createDataService as createMariadbData } from "../../../src/engines/mariadb/data.ts"
import { mariadbDialect } from "../../../src/engines/mariadb/dialect.ts"
import { readPlan as readMariadbPlan } from "../../../src/engines/mariadb/explain.ts"
import { createCatalogService as createMysqlCatalog } from "../../../src/engines/mysql/catalog.ts"
import { openConnection } from "../../../src/engines/mysql/client/connection.ts"
import { createDataService as createMysqlData } from "../../../src/engines/mysql/data.ts"
import { mysqlDialect } from "../../../src/engines/mysql/dialect.ts"
import { readPlan as readMysqlPlan } from "../../../src/engines/mysql/explain.ts"
import { engineFor } from "./subject.ts"

/** Reads the URL of a development server, such as `mysql://user:password@127.0.0.1:54330/shop`. */
function readUrl(engine: string, text: string): UnsavedServer {
  const url = new URL(text)
  return {
    target: {
      host: url.hostname,
      port: Number(url.port),
      database: url.pathname.slice(1),
      user: url.username,
      sslMode: "prefer",
      sslRootCert: null,
      readOnly: false,
      engine,
    },
    password: new Secret(url.password),
    options: {},
    warnings: [],
  }
}

function profileFor(engine: string): ProfileRules {
  return {
    fields: inventedProfile.fields,
    defaultPort: 3306,
    urlSchemes: [engine],
    files: null,
    readUrl: (url) => readUrl(engine, url),
    readUrlFields: inventedProfile.readUrlFields,
    passwordHelp: inventedProfile.passwordHelp,
    passwordElsewhere: inventedProfile.passwordElsewhere,
    passwordPlace: inventedProfile.passwordPlace,
  }
}

/** An engine whose plans, URL and name of the server are the real ones. */
export function wholeEngine(isMariaDb: boolean): Engine {
  const engine = engineFor(isMariaDb)
  const readPlan = (
    connection: Connection,
    sql: string,
    options: ReadPlanOptions,
  ): Promise<ReadPlan> =>
    isMariaDb ? readMariadbPlan(connection, sql, options) : readMysqlPlan(connection, sql, options)
  return {
    id: engine.id,
    name: engine.name,
    capabilities: {
      schemas: true,
      databases: false,
      readOnly: true,
      explain: "measure-reads",
      enforcesSizes: true,
    },
    profile: profileFor(engine.id),
    types: engine.types,
    dialect: engine.dialect,
    describeServer: ({ version }) => `${engine.name} ${version}`,
    rowSecurity: null,
    buildChanges: engine.buildChanges,
    buildComparison: engine.buildComparison,
    readPlan,
  }
}

/** What opens the connections, and reads and writes through them. */
export function wholeDriver(isMariaDb: boolean): EngineDriver {
  const catalog = isMariaDb ? createMariadbCatalog() : createMysqlCatalog()
  const dialect = isMariaDb ? mariadbDialect : mysqlDialect
  const connections: ConnectionService = {
    connect: (target, password, options = {}) =>
      openConnection(target, password, {
        dialect,
        // Only for the development server, whose certificate proves nothing and whose password is
        // public: MySQL asks for the password itself after a wrong one.
        allowCleartextPassword: true,
        timeoutMs: options.timeoutMs ?? 60_000,
      }),
  }
  return {
    id: isMariaDb ? "mariadb" : "mysql",
    connections,
    catalog,
    data: isMariaDb ? createMariadbData(catalog) : createMysqlData(catalog),
    findPassword: async () => null,
  }
}
