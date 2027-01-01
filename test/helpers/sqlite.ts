// SQLite files for the tests, each in a temporary folder of its own.
import assert from "node:assert/strict"
import { mkdtempSync, readdirSync, renameSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { removeFolder } from "../../src/config/disk.ts"
import type { ConnectionTarget } from "../../src/core/connection.ts"
import type { SqliteConnection } from "../../src/engines/sqlite/connection.ts"
import { runningOwners } from "../../src/engines/sqlite/owner-process.ts"
import { createConnectionService, sqliteConnectionOf } from "../../src/engines/sqlite/service.ts"

/** With a space, and characters that a URL or the code page of Windows would change. */
export const fileName = "shop é 漢 #1 50%.db"

/** How long the statements of the tests wait for a lock. */
export const lockTimeoutMs = 200

const service = createConnectionService({ lockTimeoutMs })

/** The target of a file. */
export function fileTarget(file: string, readOnly = false): ConnectionTarget {
  return {
    host: "",
    port: 0,
    database: file,
    user: "",
    sslMode: "disable",
    sslRootCert: null,
    readOnly,
    engine: "sqlite",
  }
}

/** Opens a file, for the caller to close. */
export async function openFile(file: string, readOnly = false): Promise<SqliteConnection> {
  return sqliteConnectionOf(await service.connect(fileTarget(file, readOnly), null))
}

/** Gives `use` a temporary folder, then checks that nothing keeps its files open. */
export async function withFolder(use: (folder: string) => Promise<void>): Promise<void> {
  const folder = mkdtempSync(join(tmpdir(), "postuisql-sqlite-"))
  try {
    await use(folder)
    assert.deepEqual(runningOwners(), [])
    for (const name of readdirSync(folder)) {
      // Windows refuses it while a process has the file open.
      renameSync(join(folder, name), join(folder, `closed ${name}`))
    }
  } finally {
    removeFolder(folder)
  }
}

/** Creates an empty file, which SQLite reads as an empty database. Returns its path. */
export function newFile(folder: string, name = fileName): string {
  const file = join(folder, name)
  writeFileSync(file, "")
  return file
}

/** Gives `use` a connection to a new file where `setup` ran, and closes it. */
export async function withFile(
  setup: string,
  use: (connection: SqliteConnection, file: string) => Promise<void>,
): Promise<void> {
  await withFolder(async (folder) => {
    const file = newFile(folder)
    const connection = await openFile(file)
    try {
      await connection.query(setup)
      await use(connection, file)
    } finally {
      await connection.close()
    }
  })
}

/** Compares values as JSON: scriptc 0.6.0 does not compile `deepEqual` of values of mixed types. */
export function same(actual: unknown, expected: unknown, message?: string): void {
  assert.equal(JSON.stringify(actual), JSON.stringify(expected), message)
}

/** A query of one row that takes long enough to be stopped: more than a minute. */
export const slowQuery =
  "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n LIMIT 1000000000) SELECT count(*), sum(i % 7) FROM n"

/** A query that gives the numbers from 1. */
export function numbersTo(count: number): string {
  return `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n LIMIT ${count}) SELECT i, 'row ' || i AS name FROM n`
}

/** Waits for a statement to begin. */
export function pause(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}
