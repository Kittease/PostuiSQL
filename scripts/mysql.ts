// The development servers of MySQL and MariaDB: runs the client in the container of each, loads the
// seed of seed/mysql/, copies databases. Both run the same files, but for a few that name one of them.
//
// A schema is a database here, so a copy of the seed is two databases: `shop` and `shop_audit`. The
// files write the second one `audit`, between backquotes, and it is replaced before they run.
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { temporaryName } from "./database.ts"
import type { DevelopmentServer } from "./servers.ts"

const root = fileURLToPath(new URL("..", import.meta.url))
const seedDirectory = join(root, "seed", "mysql")

/** What the two servers do not have in common. */
interface System {
  /** The id of the engine, which is also its service, its client and the scheme of its URLs. */
  readonly id: "mysql" | "mariadb"
  readonly name: string
  readonly port: number
}

/** An account of the development servers. Its password is always `postuisql`. */
type Account = "postuisql" | "root"

/** The step of the seed that a file belongs to, from the start of its name. */
type Step = "01-accounts" | "02-schema" | "03-data" | "04-objects"

/** The name of the second database of a copy, where the events are. */
export function auditOf(database: string): string {
  return `${database}_audit`
}

/** Runs SQL with the client of the container, and returns the rows as `DevelopmentServer.run` says. */
function run(
  system: System,
  database: string | null,
  sql: string,
  account: Account = "postuisql",
): string {
  // Not destructured: scriptc cannot, and integration tests also run as native executables.
  const result = spawnSync(
    "docker",
    [
      ...["compose", "exec", "-T", "-e", "MYSQL_PWD=postuisql", system.id],
      // Only XML tells NULL from the text "NULL".
      ...[system.id, `--user=${account}`, "--default-character-set=utf8mb4", "--xml"],
      ...(database === null ? [] : [`--database=${database}`]),
    ],
    { cwd: root, encoding: "utf8", input: sql, maxBuffer: 64 * 1024 * 1024 },
  )
  if (result.error && "code" in result.error && result.error.code === "ENOENT") {
    throw new Error("Docker is not installed or not on the PATH. Install it, then try again.")
  }
  if (/is not running|cannot connect to the docker daemon/i.test(result.stderr ?? "")) {
    throw new Error(
      `The development server of ${system.name} is not running. Start Docker, run npm run db:up -- ${system.id}, then try again.`,
    )
  }
  if (result.status !== 0) {
    throw new Error(
      `${system.id} failed on database ${database ?? "(none)"}: ${result.error?.message ?? result.stderr.trim()}`,
    )
  }
  return linesOf(result.stdout)
}

/** Reads the rows that the client wrote as XML. No value has a `<`: it is escaped. */
function linesOf(xml: string): string {
  const rows: string[][] = []
  for (const match of xml.matchAll(/<row>|<field name="[^"]*"(?: xsi:nil="true" \/>|>([^<]*)<)/g)) {
    if (match[0] === "<row>") {
      rows.push([])
    } else {
      rows.at(-1)?.push(unescaped(match[1] ?? ""))
    }
  }
  return rows.map((row) => row.join("|")).join("\n")
}

function unescaped(text: string): string {
  return text
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&amp;", "&")
}

/** The files that a server runs, in order: `04-objects.mariadb.sql` is for MariaDB only. */
function seedFiles(system: System): string[] {
  return readdirSync(seedDirectory)
    .filter((file) => file.endsWith(".sql"))
    .filter((file) => file.split(".").length === 2 || file.endsWith(`.${system.id}.sql`))
    .sort()
}

/** The SQL of one step of the seed, for a copy of this name. */
function seedOf(system: System, step: Step, database: string): string {
  return seedFiles(system)
    .filter((file) => file.startsWith(`${step}.`))
    .map((file) => readFileSync(join(seedDirectory, file), "utf8"))
    .join("\n")
    .replaceAll("`audit`", `\`${auditOf(database)}\``)
}

/** The databases that hold the rows of this checkout's seed, as `templateName` for PostgreSQL. */
function templateOf(system: System): string {
  const hash = createHash("sha256")
  for (const file of seedFiles(system)) {
    hash.update(file).update(readFileSync(join(seedDirectory, file)))
  }
  return `seed_${hash.digest("hex").slice(0, 12)}`
}

/** The tables of a copy, or none when there is no such copy. */
function tablesOf(
  system: System,
  database: string,
  account?: Account,
): { database: string; table: string }[] {
  const lines = run(
    system,
    null,
    `SELECT table_schema AS a, table_name AS b FROM information_schema.tables
     WHERE table_schema IN ('${database}', '${auditOf(database)}') AND table_type = 'BASE TABLE'
     ORDER BY a, b`,
    account,
  )
  return lines
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => {
      const [schema = "", table = ""] = line.split("|")
      return { database: schema, table }
    })
}

function createDatabases(name: string): string {
  return `CREATE DATABASE ${name} CHARACTER SET utf8mb4;
          CREATE DATABASE ${auditOf(name)} CHARACTER SET utf8mb4;`
}

function exists(system: System, database: string): boolean {
  const sql = `SELECT 1 FROM information_schema.schemata WHERE schema_name = '${database}'`
  return run(system, null, sql) === "1"
}

/**
 * Drops a copy. The server waits for the transactions that use a table before it drops it, so the
 * sessions that are in one of the two databases are closed first.
 */
function drop(system: System, database: string): void {
  const names = `'${database}', '${auditOf(database)}'`
  const sessions = run(
    system,
    null,
    `SELECT id FROM information_schema.processlist WHERE db IN (${names})`,
  )
  for (const session of sessions.split("\n").filter((id) => id !== "")) {
    try {
      run(system, null, `KILL ${session}`)
    } catch {
      // It left by itself.
    }
  }
  run(
    system,
    null,
    `SET lock_wait_timeout = 60;
     DROP DATABASE IF EXISTS ${database};
     DROP DATABASE IF EXISTS ${auditOf(database)};`,
  )
}

/**
 * Loads the tables and their rows once. They appear under the name of the template all at the same
 * time, when they are complete: neither server can rename a database, but both can move tables.
 */
function load(system: System): void {
  const template = templateOf(system)
  // As root, the only account of a new server: the first file of the seed creates the others.
  if (isLoaded(system, template, "root")) {
    return
  }
  run(system, null, seedOf(system, "01-accounts", template), "root")
  const draft = temporaryName()
  try {
    run(system, null, createDatabases(draft))
    for (const step of ["02-schema", "03-data"] as const) {
      try {
        run(system, draft, seedOf(system, step, draft))
      } catch (error) {
        throw new Error(`Could not load seed/mysql/${step}.sql`, { cause: error })
      }
    }
    const moves = tablesOf(system, draft).map(({ database, table }) => {
      const target = database === draft ? template : auditOf(template)
      return `\`${database}\`.\`${table}\` TO \`${target}\`.\`${table}\``
    })
    run(
      system,
      null,
      `CREATE DATABASE IF NOT EXISTS ${template} CHARACTER SET utf8mb4;
       CREATE DATABASE IF NOT EXISTS ${auditOf(template)} CHARACTER SET utf8mb4;
       RENAME TABLE ${moves.join(", ")};`,
    )
  } catch (error) {
    // Another process may have finished the same work first.
    if (!isLoaded(system, template)) {
      throw error
    }
  } finally {
    drop(system, draft)
  }
}

function isLoaded(system: System, template: string, account?: Account): boolean {
  return tablesOf(system, template, account).length > 0
}

/** Creates the tables and the objects of the seed again, and copies the rows of the template. */
function clone(system: System, database: string): void {
  const template = templateOf(system)
  // The server computes the generated columns, and refuses a value for them.
  const columns = run(
    system,
    null,
    `SET SESSION group_concat_max_len = 65536;
     SELECT c.table_schema, c.table_name, group_concat(
       concat('\`', replace(c.column_name, '\`', '\`\`'), '\`') ORDER BY c.ordinal_position
     )
     FROM information_schema.columns AS c
     WHERE c.table_schema IN ('${template}', '${auditOf(template)}')
       AND coalesce(c.generation_expression, '') = ''
     GROUP BY c.table_schema, c.table_name`,
  )
  if (columns === "") {
    throw new Error(
      `The seed is not loaded on the server. Run npm run db:up -- ${system.id}, then try again.`,
    )
  }
  const copies = columns.split("\n").map((line) => {
    const [schema = "", table = "", names = ""] = line.split("|")
    const target = schema === template ? database : auditOf(database)
    return `INSERT INTO \`${target}\`.\`${table}\` (${names})
            SELECT ${names} FROM \`${schema}\`.\`${table}\`;`
  })
  run(system, null, createDatabases(database))
  try {
    run(
      system,
      database,
      `${seedOf(system, "02-schema", database)}
       -- The rows are right already, and some have dates that the server refuses otherwise.
       SET foreign_key_checks = 0, unique_checks = 0, sql_mode = '';
       -- Without it, each row of the template is locked while it is read.
       SET SESSION TRANSACTION ISOLATION LEVEL READ COMMITTED;
       ${copies.join("\n")}
       SET foreign_key_checks = 1, unique_checks = 1, sql_mode = DEFAULT;
       ${seedOf(system, "04-objects", database)}`,
    )
  } catch (error) {
    drop(system, database)
    throw error
  }
}

/** Drops the temporary databases that a killed process left more than an hour ago. */
function clean(system: System): void {
  const limit = Date.now() / 1000 - 3600
  // As root, because this runs before `load`, which creates the other accounts of a new server.
  const names = run(system, null, "SELECT schema_name FROM information_schema.schemata", "root")
  const stale = names
    .split("\n")
    .filter((name) => Number(/^test_([0-9]+)_/.exec(name)?.[1] ?? Infinity) < limit)
    .map((name) => name.replace(/_audit$/, ""))
  for (const name of new Set(stale)) {
    drop(system, name)
  }
}

function serverFor(system: System): DevelopmentServer {
  return {
    engine: system.id,
    service: system.id,
    url: (database) => {
      const url = `${system.id}://postuisql:postuisql@127.0.0.1:${system.port}/${database}`
      // MySQL asks for the password itself at the first login. This one is public.
      return system.id === "mysql" ? `${url}?allow_cleartext_password=true` : url
    },
    run: (database, sql) => run(system, database, sql),
    exists: (database) => exists(system, database),
    load: () => load(system),
    clone: (database) => clone(system, database),
    drop: (database) => drop(system, database),
    clean: () => clean(system),
  }
}

/** The development server of MySQL. */
export const mysqlServer: DevelopmentServer = serverFor({ id: "mysql", name: "MySQL", port: 54330 })

/** The development server of MariaDB. */
export const mariadbServer: DevelopmentServer = serverFor({
  id: "mariadb",
  name: "MariaDB",
  port: 54331,
})
