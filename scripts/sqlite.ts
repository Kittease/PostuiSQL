// The development databases of SQLite: files in a temporary folder that every checkout shares. There is
// no server to start. `node:sqlite` opens them here, without our own client.
import { createHash } from "node:crypto"
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { fileURLToPath } from "node:url"
import { temporaryName } from "./database.ts"
import type { DevelopmentServer } from "./servers.ts"

const seedDirectory = fileURLToPath(new URL("../seed/sqlite", import.meta.url))
const directory = join(tmpdir(), "postuisql-sqlite-databases")

/** What SQLite can leave beside a file. */
const besides = ["-journal", "-wal", "-shm"]

/** The file of a database. */
export function fileOf(database: string): string {
  return join(directory, `${database}.db`)
}

function exists(database: string): boolean {
  return existsSync(fileOf(database))
}

/** Gives `use` a file that is open to write. A missing one is refused, where SQLite would create it. */
function open<Result>(database: string, use: (db: DatabaseSync) => Result): Result {
  if (!exists(database)) {
    throw new Error(`There is no file ${fileOf(database)}. Run npm run db:up -- sqlite.`)
  }
  const db = new DatabaseSync(fileOf(database), { timeout: 60_000 })
  try {
    return use(db)
  } finally {
    db.close()
  }
}

/** Runs each statement of a text, and returns the rows as `DevelopmentServer.run` says. */
function run(database: string, sql: string): string {
  return open(database, (db) => {
    const lines: string[] = []
    let rest = sql.trim()
    while (rest !== "") {
      // Only the first statement is prepared, and `sourceSQL` is its text.
      const statement = db.prepare(rest)
      statement.setReturnArrays(true)
      statement.setReadBigInts(true)
      for (const row of statement.all() as unknown as unknown[][]) {
        lines.push(row.map((value) => (value === null ? "" : String(value))).join("|"))
      }
      rest = rest.slice(statement.sourceSQL.length).trim()
    }
    return lines.join("\n")
  })
}

function seedFiles(): string[] {
  return readdirSync(seedDirectory)
    .filter((file) => file.endsWith(".sql"))
    .sort()
}

/** The file that holds the seed of this checkout, as `templateName` for PostgreSQL. */
function templateName(): string {
  const hash = createHash("sha256")
  for (const file of seedFiles()) {
    hash.update(file).update(readFileSync(join(seedDirectory, file)))
  }
  return `seed_${hash.digest("hex").slice(0, 12)}`
}

/** Runs every file of `seed/sqlite/` in a new database. */
function loadSeed(database: string): void {
  const db = new DatabaseSync(fileOf(database))
  try {
    // A draft that is lost is made again.
    db.exec("PRAGMA journal_mode = OFF; PRAGMA synchronous = OFF; PRAGMA temp_store = MEMORY")
    db.function("md5", { deterministic: true }, (text) =>
      createHash("md5").update(String(text)).digest("hex"),
    )
    for (const file of seedFiles()) {
      try {
        db.exec(readFileSync(join(seedDirectory, file), "utf8"))
      } catch (error) {
        throw new Error(`Could not load seed/sqlite/${file}`, { cause: error })
      }
    }
  } finally {
    db.close()
  }
}

/** Loads the seed into its template, unless that is already done. */
function load(): void {
  const template = templateName()
  if (exists(template)) {
    return
  }
  mkdirSync(directory, { recursive: true })
  // Renaming comes last, so a file with the template's name is always complete.
  const draft = temporaryName()
  try {
    loadSeed(draft)
    renameSync(fileOf(draft), fileOf(template))
  } catch (error) {
    drop(draft)
    // Another process may have finished the same work first.
    if (!exists(template)) {
      throw error
    }
  }
}

function clone(database: string): void {
  const template = templateName()
  if (!exists(template)) {
    throw new Error(
      "The seed of SQLite is not loaded. Run npm run db:up -- sqlite, then try again.",
    )
  }
  copyFileSync(fileOf(template), fileOf(database))
}

/**
 * Removes a file. Nobody can be told to close it: it stays whole for a program that has it open, and
 * Windows refuses to remove it until then.
 */
function drop(database: string): void {
  for (const path of [fileOf(database), ...besides.map((end) => fileOf(database) + end)]) {
    rmSync(path, { force: true, maxRetries: 10, retryDelay: 100 })
  }
}

/** Removes the temporary files that a killed process left more than an hour ago. */
function clean(): void {
  if (!existsSync(directory)) {
    return
  }
  const limit = Date.now() / 1000 - 3600
  for (const file of readdirSync(directory)) {
    if (Number(/^test_([0-9]+)_/.exec(file)?.[1] ?? Infinity) < limit) {
      rmSync(join(directory, file), { force: true })
    }
  }
}

/** The development files of SQLite. */
export const sqliteServer: DevelopmentServer = {
  engine: "sqlite",
  service: null,
  url: (database) => `sqlite:${fileOf(database)}`,
  run,
  exists,
  load,
  clone,
  drop,
  clean,
}
