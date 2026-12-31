// The development server of PostgreSQL: runs psql in its container, loads the seed, clones databases.
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import type { DevelopmentServer } from "./servers.ts"

const root = fileURLToPath(new URL("..", import.meta.url))
const seedDirectory = join(root, "seed")

/** A role of the development server. Its password is its name. */
export type Role = "postuisql" | "readonly"

/** Where a program on this machine reaches a database of the development server. */
export function databaseUrl(database: string, role: Role = "postuisql"): string {
  return `postgres://${role}:${role}@127.0.0.1:54329/${database}`
}

/**
 * Runs SQL with the psql of the container, so that nothing but Docker has to be installed.
 * Returns the rows, one per line, with `|` between columns. Throws on the first SQL error.
 */
export function psql(database: string, sql: string, role: Role = "postuisql"): string {
  // The container's own name, unlike its socket or 127.0.0.1, makes the server ask for a password.
  const url = `postgres://${role}:${role}@postgres:5432/${database}`
  // Not destructured: scriptc cannot, and integration tests also run as native executables.
  const result = spawnSync(
    "docker",
    [
      ...["compose", "exec", "-T", "postgres"],
      ...["psql", "--no-psqlrc", "--quiet", "--no-align", "--tuples-only"],
      ...["--set=ON_ERROR_STOP=1", url],
    ],
    { cwd: root, encoding: "utf8", input: sql, maxBuffer: 64 * 1024 * 1024 },
  )
  if (result.error && "code" in result.error && result.error.code === "ENOENT") {
    throw new Error("Docker is not installed or not on the PATH. Install it, then try again.")
  }
  if (/is not running|cannot connect to the docker daemon/i.test(result.stderr ?? "")) {
    throw new Error(
      "The development database is not running. Start Docker, run npm run db:up, then try again.",
    )
  }
  if (result.status !== 0) {
    throw new Error(
      `psql failed on database ${database}: ${result.error?.message ?? result.stderr.trim()}`,
    )
  }
  return result.stdout.trimEnd()
}

/** Tells whether the server has a database of this name. */
export function databaseExists(name: string): boolean {
  return psql("postgres", `SELECT 1 FROM pg_database WHERE datname = '${name}'`) === "1"
}

/** Tells whether the server has a role of this name. */
export function roleExists(name: string): boolean {
  return psql("postgres", `SELECT 1 FROM pg_roles WHERE rolname = '${name}'`) === "1"
}

/** Drops a database if it exists, closing the sessions that use it. */
export function dropDatabase(name: string): void {
  psql("postgres", `DROP DATABASE IF EXISTS ${name} WITH (FORCE)`)
}

/** Drops a role if it exists. Drop the databases where it has privileges first. */
export function dropRole(name: string): void {
  psql("postgres", `DROP ROLE IF EXISTS ${name}`)
}

/** A new name for a database that lives as long as one test file. Its roles start with it. */
export function temporaryName(): string {
  const seconds = Math.floor(Date.now() / 1000)
  return `test_${seconds}_${crypto.randomUUID().slice(0, 8)}`
}

/** Drops the temporary databases and roles that a killed process left more than an hour ago. */
export function dropStaleObjects(): void {
  const isStale = (column: string) =>
    `${column} ~ '^test_[0-9]+_'
       AND substring(${column} FROM '^test_([0-9]+)_')::bigint < extract(epoch FROM now()) - 3600`
  psql(
    "postgres",
    // Another process may be dropping the same ones: errors do not matter here.
    `\\set ON_ERROR_STOP off
     SELECT format('DROP DATABASE IF EXISTS %I WITH (FORCE)', datname)
     FROM pg_database
     WHERE ${isStale("datname")}
     \\gexec
     SELECT format('DROP ROLE IF EXISTS %I', rolname)
     FROM pg_roles
     WHERE ${isStale("rolname")}
     \\gexec`,
  )
}

/** Runs every file of `seed/` in a new database. */
export function loadSeed(name: string): void {
  psql("postgres", `CREATE DATABASE ${name}`)
  for (const file of seedFiles()) {
    try {
      psql(name, readFileSync(join(seedDirectory, file), "utf8"))
    } catch (error) {
      throw new Error(`Could not load seed/${file}`, { cause: error })
    }
  }
}

/**
 * The database that holds the seed of this checkout. The name changes with the content of
 * `seed/`, so checkouts with different seeds share the server without disturbing each other.
 */
export function templateName(): string {
  const hash = createHash("sha256")
  for (const file of seedFiles()) {
    hash.update(file).update(readFileSync(join(seedDirectory, file)))
  }
  return `seed_${hash.digest("hex").slice(0, 12)}`
}

/** Loads the seed into its template, unless that is already done. */
export function ensureTemplate(): void {
  const template = templateName()
  if (databaseExists(template)) {
    return
  }
  // Renaming comes last, so a database with the template's name is always complete.
  const draft = temporaryName()
  try {
    loadSeed(draft)
    psql(
      "postgres",
      `ALTER DATABASE ${draft} ALLOW_CONNECTIONS false;
       ALTER DATABASE ${draft} RENAME TO ${template}`,
    )
  } catch (error) {
    dropDatabase(draft)
    // Another process may have finished the same work first.
    if (!databaseExists(template)) {
      throw error
    }
  }
}

/** Creates a database with the content of the seed. `ensureTemplate` must have run before. */
export function cloneSeed(name: string): void {
  const template = templateName()
  if (!databaseExists(template)) {
    throw new Error("The seed is not loaded on the server. Run npm run db:up, then try again.")
  }
  psql("postgres", `CREATE DATABASE ${name} TEMPLATE ${template} STRATEGY file_copy`)
}

/** Puts a database back to the content of the seed, closing the sessions that use it. */
export function resetDatabase(name: string): void {
  ensureTemplate()
  dropDatabase(name)
  cloneSeed(name)
}

/** What the functions above are for the scripts and the tests that take an engine. */
export const postgresqlServer: DevelopmentServer = {
  engine: "postgresql",
  service: "postgres",
  url: (database) => databaseUrl(database),
  run: (database, sql) => psql(database, sql),
  exists: databaseExists,
  load: ensureTemplate,
  clone: cloneSeed,
  drop: dropDatabase,
  clean: dropStaleObjects,
}

function seedFiles(): string[] {
  return readdirSync(seedDirectory)
    .filter((file) => file.endsWith(".sql"))
    .sort()
}
