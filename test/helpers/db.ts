import { after } from "node:test"
import {
  cloneSeed,
  databaseUrl,
  dropDatabase,
  dropRole,
  psql,
  type Role,
  temporaryName,
} from "../../scripts/database.ts"
import type { DevelopmentServer } from "../../scripts/servers.ts"

/**
 * The other sessions of the current database, to write after `FROM` and to narrow with `AND`. The
 * activity of the server also lists its own workers, for an autovacuum or a parallel query: they come
 * and go by themselves, so a test that counts them fails now and then. To prove what one session did,
 * read the row of its `pid` instead.
 */
export const otherSessions = `pg_stat_activity
  WHERE datname = current_database() AND backend_type = 'client backend' AND pid <> pg_backend_pid()`

/** A private copy of the seed of an engine. */
export interface EngineDatabase {
  readonly name: string
  /** What to give to PostuiSQL to open it, as a user who can write. */
  readonly url: string
  /** Runs SQL without our own client, as `DevelopmentServer.run` describes. */
  readonly run: (sql: string) => string
}

/**
 * Creates a database with the content of the seed of an engine, and drops it after the tests. Call
 * it as `createTestDatabase`, which is for the tests of PostgreSQL and gives them more.
 */
export function createDatabaseOn(server: DevelopmentServer): EngineDatabase {
  const name = temporaryName()
  server.clone(name)
  after(() => server.drop(name))
  return { name, url: server.url(name), run: (sql) => server.run(name, sql) }
}

/** A private copy of the seed of PostgreSQL. */
export interface TestDatabase {
  name: string
  /** Connection URL for a role: `postuisql` (superuser, the default) or `readonly`. */
  url(role?: Role): string
  /**
   * Runs SQL with psql and returns the rows, one per line, with `|` between columns.
   * Throws on the first SQL error, with the message of the server.
   */
  psql(sql: string, role?: Role): string
  /**
   * Creates a role without any privilege, for `SET ROLE` or `GRANT`, and returns its name. It is
   * dropped after the database. Roles belong to the whole server, which other runs use at the same
   * moment: a test never creates one with a fixed name.
   */
  createRole(): string
}

/**
 * Creates a database with the content of the seed of PostgreSQL, and drops it after the tests.
 *
 * Call it once at the top of an integration test file. The file may then write anything:
 * no other file or process uses that database. Inside a `describe`, the database is dropped
 * at the end of that suite. Throws when the development server is not running.
 *
 * ```ts
 * const db = createTestDatabase()
 *
 * test("counts the events", () => {
 *   assert.equal(db.psql("SELECT count(*) FROM audit.events"), "1000000")
 * })
 * ```
 */
export function createTestDatabase(): TestDatabase {
  const name = temporaryName()
  const roles: string[] = []
  cloneSeed(name)
  after(() => {
    try {
      // First, because a role that has privileges in a database cannot be dropped.
      dropDatabase(name)
    } finally {
      for (const role of roles) {
        dropRole(role)
      }
    }
  })
  return {
    name,
    url: (role) => databaseUrl(name, role),
    psql: (sql, role) => psql(name, sql, role),
    createRole: () => {
      const role = `${name}_role_${roles.length + 1}`
      roles.push(role)
      psql(name, `CREATE ROLE ${role}`)
      return role
    },
  }
}
