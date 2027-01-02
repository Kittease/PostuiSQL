// How to reach the servers of MySQL and MariaDB, for the drivers of both.
import type {
  CatalogService,
  DataService,
  Dialect,
  EngineDriver,
  FoundPassword,
} from "../../core/index.ts"
import { openConnection } from "./client/connection.ts"
import { passwordVariable } from "./create-profile-rules.ts"

/** What differs from one engine to the other. */
export interface DriverParts {
  /** The id of the engine. */
  readonly id: string
  readonly isMariaDb: boolean
  readonly dialect: Dialect
  readonly catalog: CatalogService
  readonly data: DataService
}

/** Creates a driver. It opens no connection yet. */
export function createDriver({ id, isMariaDb, dialect, catalog, data }: DriverParts): EngineDriver {
  return {
    id,
    connections: {
      connect: (target, password, options = {}) =>
        openConnection(target, password, {
          dialect,
          isMariaDb,
          allowCleartextPassword: target.allowCleartextPassword === true,
          signal: options.signal,
          timeoutMs: options.timeoutMs,
          applicationName: options.applicationName,
          route: options.route,
        }),
    },
    catalog,
    data,
    findPassword: async () => passwordIn(process.env),
  }
}

/** Looks where the programs of both servers do. They also read `~/.my.cnf`, which we do not. */
export function passwordIn(
  env: Readonly<Record<string, string | undefined>>,
): FoundPassword | null {
  const password = env[passwordVariable]
  return password === undefined || password === "" ? null : { password, source: "environment" }
}
