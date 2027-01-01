// Opens SQLite files for the rest of the program.
import type { Connection, ConnectionService } from "../../core/index.ts"
import { openConnection, SqliteConnection } from "./connection.ts"

/** How long to wait for the file to be open, as for the server of another engine. */
const openTimeoutMs = 10_000

/** How long a statement waits for another program that locks the file. */
const defaultLockTimeoutMs = 5000

/** Settings of `createConnectionService`. */
export interface SqliteServiceOptions {
  readonly lockTimeoutMs?: number
}

/**
 * Creates the service that opens SQLite files. The file of a target is its `database`; its host, its
 * user and the password mean nothing here. Nothing is started before `connect`.
 */
export function createConnectionService({
  lockTimeoutMs = defaultLockTimeoutMs,
}: SqliteServiceOptions = {}): ConnectionService {
  return {
    connect: (target, _password, options = {}) =>
      openConnection(target, lockTimeoutMs, {
        signal: options.signal,
        timeoutMs: options.timeoutMs ?? openTimeoutMs,
      }),
  }
}

/**
 * The connection of this engine behind a `Connection`, for what only it has: `executeAll` and
 * `numbers`. Throws for a connection of another engine.
 */
export function sqliteConnectionOf(connection: Connection): SqliteConnection {
  if (!(connection instanceof SqliteConnection)) {
    throw new Error("This connection is not one of SQLite.")
  }
  return connection
}
