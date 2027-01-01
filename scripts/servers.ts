// The development servers, one for each engine: what `scripts/db.ts` prepares and the tests use.
import { postgresqlServer } from "./database.ts"
import { mariadbServer, mysqlServer } from "./mysql.ts"
import { sqliteServer } from "./sqlite.ts"

/**
 * Where the databases of one engine are during development, with the data of its seed. A database
 * belongs to whoever created it: a test gets a copy of the seed, and drops it.
 */
export interface DevelopmentServer {
  /** The id of its `Engine`. */
  readonly engine: string
  /** Its service in `docker-compose.yml`, or null for an engine that needs no server. */
  readonly service: string | null
  /** What to give to PostuiSQL to open a database, as a user who can write. */
  readonly url: (database: string) => string
  /**
   * Runs SQL without our own client, as that same user. Returns the rows of the queries, one per
   * line, with `|` between columns and nothing for NULL. Throws on the first error, with the message
   * of the server.
   */
  readonly run: (database: string, sql: string) => string
  readonly exists: (database: string) => boolean
  /** Loads the seed once, for `clone` to copy. Does nothing when this version of it is there. */
  readonly load: () => void
  /** Creates a database with the content of the seed. `load` must have run before. */
  readonly clone: (database: string) => void
  /** Drops a database if it exists, closing the sessions that use it. */
  readonly drop: (database: string) => void
  /** Drops what killed tests left more than an hour ago. */
  readonly clean: () => void
}

/** The server of each engine that has one. The order means nothing. */
export const developmentServers: readonly DevelopmentServer[] = [
  postgresqlServer,
  mysqlServer,
  mariadbServer,
  sqliteServer,
]

/** Finds the server of an engine by its id. Throws an error that names the id when there is none. */
export function serverOf(engine: string): DevelopmentServer {
  const server = developmentServers.find((one) => one.engine === engine)
  if (server === undefined) {
    const known = developmentServers.map((one) => one.engine).sort()
    throw new Error(
      `There is no development server for the engine "${engine}". Use one of these: ${known.join(", ")}.`,
    )
  }
  return server
}
