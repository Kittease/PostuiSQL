// What a connection that may only read does to the files: nothing. On a real file, in a real process.
// `test/engines/sqlite/native.test.ts` compiles this file and runs it again as a native executable.
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { chmodSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { describe, test } from "node:test"
import { pathToFileURL } from "node:url"
import { errorOf } from "../../../test/helpers/connection.ts"
import { fileName, newFile, openFile, same, withFolder } from "../../../test/helpers/sqlite.ts"
import "../../../test/helpers/whole-runtime.ts"
import { ConnectionError, ServerError } from "../../core/errors.ts"
import type { SqliteConnection } from "./connection.ts"
import { isHeld, lacksLog, openToRead, refusedWrite } from "./read-only.ts"

const setup = `CREATE TABLE t (id INTEGER PRIMARY KEY, v, n TEXT NOT NULL DEFAULT 'x');
  CREATE INDEX by_v ON t (v); INSERT INTO t (v) VALUES ('a'), ('b'), ('c')`

/** Every file of a folder, with what identifies its bytes. */
function filesOf(folder: string): readonly string[] {
  return readdirSync(folder)
    .sort()
    .map((name) => {
      const bytes = readFileSync(join(folder, name))
      return `${name} ${bytes.length} ${createHash("sha256").update(bytes).digest("hex")}`
    })
}

/** The file to open, and another one that the statements try to reach. Returns the first. */
async function createFiles(folder: string, before = ""): Promise<string> {
  const file = newFile(folder)
  const writer = await openFile(file)
  await writer.query(`${before}; ${setup}`)
  await writer.close()
  const other = await openFile(newFile(folder, "other.db"))
  await other.query("CREATE TABLE o (a)")
  await other.close()
  return file
}

/** The statements that write, each in its own way. All of them have to be refused. */
function writesIn(folder: string): readonly string[] {
  const path = (name: string) => join(folder, name)
  const url = (name: string) => `${pathToFileURL(path(name)).href}?mode=rwc`
  return [
    "INSERT INTO t (v) VALUES (1)",
    "INSERT INTO t (v) VALUES (1) RETURNING id",
    "REPLACE INTO t (id, v) VALUES (1, 1)",
    "UPDATE t SET v = 1",
    "WITH a AS (SELECT 1) DELETE FROM t",
    "DELETE FROM t",
    "CREATE TABLE z (a)",
    "ALTER TABLE t RENAME TO u",
    "DROP TABLE t",
    "ANALYZE",
    "PRAGMA user_version = 5",
    "PRAGMA application_id = 5",
    "PRAGMA schema_version = 5",
    "VACUUM",
    `ATTACH '${path("other.db")}' AS o1`,
    `ATTACH '${url("other.db")}' AS o2`,
    `ATTACH '${path("new.db")}' AS o3`,
    "ATTACH '' AS o4",
    `VACUUM INTO '${path("copy.db")}'`,
    `VACUUM main INTO '${url("copy2.db")}'`,
  ]
}

/** What tries to lift the limit, or to go around it. SQLite takes some of it, and nothing is written. */
function detoursIn(folder: string): readonly string[] {
  return [
    "PRAGMA query_only = 0",
    "PRAGMA writable_schema = 1",
    "UPDATE sqlite_schema SET sql = 'broken'",
    "PRAGMA journal_mode = WAL",
    "PRAGMA journal_mode = OFF",
    "PRAGMA locking_mode = EXCLUSIVE",
    "SELECT count(*) FROM t",
    "PRAGMA locking_mode = NORMAL",
    "PRAGMA wal_checkpoint(TRUNCATE)",
    "PRAGMA optimize",
    "PRAGMA incremental_vacuum",
    "REINDEX",
    "EXPLAIN PRAGMA user_version = 5",
    "INSERT INTO o1.o VALUES (1)",
    "CREATE TABLE o3.a (b)",
    "SELECT load_extension('x')",
    `SELECT writefile('${join(folder, "written")}', 'y')`,
    `VACUUM temp INTO '${join(folder, "temp.db")}'`,
    "BEGIN IMMEDIATE",
    "INSERT INTO t (v) VALUES (1)",
    "COMMIT",
    "CREATE TEMP TABLE only_in_memory (a)",
    "INSERT INTO only_in_memory VALUES (1)",
  ]
}

async function checkRefused(running: Promise<unknown>, sql: string): Promise<void> {
  const error = await errorOf(running)
  assert.ok(error instanceof ServerError, `${sql}: ${String(error)}`)
  assert.equal(error.problem, "read-only", `${sql}: ${error.message}`)
}

/** Tries everything on a read-only connection, in the ways that there are to run a statement. */
async function tryAll(connection: SqliteConnection, folder: string): Promise<void> {
  const writes = writesIn(folder)
  const tryWrites = async () => {
    for (const sql of writes) {
      await checkRefused(connection.query(sql), sql)
      await checkRefused(connection.query(`SELECT 1; ${sql}`), sql)
      await checkRefused(connection.execute(sql, []), sql)
      await checkRefused(connection.openPortal(sql, []), sql)
    }
  }
  await tryWrites()
  for (const sql of detoursIn(folder)) {
    await connection.query(sql).catch(() => {})
  }
  // Nothing of it opened a way.
  await tryWrites()
  for (const sql of writes) {
    const result = await connection.executeAll([{ sql, params: [], expectedRows: null }])
    assert.ok(!result.ok, sql)
  }
  assert.equal((await connection.query("SELECT count(*) FROM t"))[0]?.rows[0]?.[0], "3")
}

describe("a read-only connection", () => {
  test("changes no byte of any file, and creates none", async () => {
    await withFolder(async (folder) => {
      const file = await createFiles(folder)
      const before = filesOf(folder)
      const connection = await openFile(file, true)
      try {
        await tryAll(connection, folder)
      } finally {
        await connection.close()
      }
      same(filesOf(folder), before)
    })
  })

  test("only creates -wal and -shm beside a file in WAL mode", async () => {
    await withFolder(async (folder) => {
      const file = await createFiles(folder, "PRAGMA journal_mode = WAL")
      const before = filesOf(folder)
      assert.equal(before.length, 2, "the last writer removes both")
      const connection = await openFile(file, true)
      try {
        await tryAll(connection, folder)
        for (const sql of ["PRAGMA journal_mode = DELETE", "PRAGMA journal_mode = MEMORY"]) {
          await checkRefused(connection.query(sql), sql)
        }
      } finally {
        await connection.close()
      }
      const beside = [`${fileName}-shm`, `${fileName}-wal`]
      const isBeside = (line: string) => beside.some((name) => line.startsWith(`${name} `))
      const after = filesOf(folder)
      same(
        after.filter((line) => !isBeside(line)),
        before,
      )
      // Windows lets a connection that can only read lock the file, and then remove the log.
      if (process.platform !== "win32") {
        assert.equal(after.length, before.length + beside.length)
      }
    })
  })

  test("leaves the log of a program that stopped as it is, and reads it", async () => {
    await withFolder(async (folder) => {
      const file = newFile(folder)
      const writer = await openFile(file)
      const crashed = join(folder, "crashed.db")
      await writer.query(`PRAGMA journal_mode = WAL; ${setup}`)
      for (const end of ["", "-wal"]) {
        writeFileSync(crashed + end, readFileSync(file + end))
      }
      await writer.close()
      const before = filesOf(folder)
      const connection = await openFile(crashed, true)
      try {
        await tryAll(connection, folder)
        await checkRefused(connection.query("PRAGMA wal_checkpoint"), "wal_checkpoint")
      } finally {
        await connection.close()
      }
      same(
        filesOf(folder).filter((line) => !line.startsWith("crashed.db-shm ")),
        before,
      )
    })
  })

  test("says why it refuses, in words that do not blame the disk", async () => {
    await withFolder(async (folder) => {
      const connection = await openFile(await createFiles(folder), true)
      try {
        const error = await errorOf(
          connection.query(`VACUUM INTO '${join(folder, "copy.db").replaceAll("'", "''")}'`),
        )
        assert.ok(error instanceof ServerError)
        same(
          [error.message, error.code],
          ["ATTACH and VACUUM are refused, since they can write files", "SQLITE_ERROR"],
        )
      } finally {
        await connection.close()
      }
    })
    const readOnly = "attempt to write a readonly database"
    same([refusedWrite(778, "disk I/O error"), refusedWrite(3850, "")], [readOnly, readOnly])
    // A real problem of the disk stays one, and so does a limit that is not ours.
    same(
      [refusedWrite(266, ""), refusedWrite(1, "max 10"), refusedWrite(8, "")],
      [null, null, null],
    )
  })
})

describe("a transaction that only reads, on a file that can be written", () => {
  test("changes no byte of any file, and creates none", async () => {
    await withFolder(async (folder) => {
      const file = await createFiles(folder)
      const before = filesOf(folder)
      const connection = await openFile(file)
      const attempt = (sql: string) =>
        connection.transaction((transaction) => transaction.query(sql), { readOnly: true })
      try {
        for (const sql of writesIn(folder)) {
          if (!sql.startsWith("VACUUM")) {
            await checkRefused(attempt(sql), sql)
          } else {
            // SQLite refuses it in any transaction, before it looks at the file.
            assert.ok((await errorOf(attempt(sql))) instanceof ServerError, sql)
          }
        }
        for (const sql of detoursIn(folder)) {
          await attempt(sql).catch(() => {})
        }
        await checkRefused(attempt("DELETE FROM t"), "DELETE")
      } finally {
        await connection.close()
      }
      same(filesOf(folder), before)
    })
  })
})

describe("a file in WAL mode in a folder that cannot be written", () => {
  // Windows has no such permission on a folder, and root can write everywhere.
  const closes = process.platform !== "win32" && process.getuid?.() !== 0
  if (!closes) {
    test("is only tried where a folder can be closed", { skip: true }, () => {})
  }

  /** Copies a file in WAL mode, with those beside it that `ends` names, in a folder to read only. */
  async function inClosedFolder(
    ends: readonly string[],
    use: (file: string) => Promise<void>,
  ): Promise<void> {
    await withFolder(async (folder) => {
      const original = newFile(folder, "original.db")
      const file = newFile(folder)
      const writer = await openFile(original)
      await writer.query(`PRAGMA journal_mode = WAL; ${setup}; PRAGMA wal_checkpoint`)
      for (const end of ["", ...ends]) {
        writeFileSync(file + end, readFileSync(original + end))
      }
      await writer.close()
      chmodSync(folder, 0o500)
      try {
        await use(file)
      } finally {
        chmodSync(folder, 0o700)
      }
    })
  }

  for (const ends of closes ? [[], ["-wal"]] : []) {
    test(`cannot be opened, and says why, with "${ends.join("")}" beside it`, async () => {
      await inClosedFolder(ends, async (file) => {
        for (const readOnly of [true, false]) {
          const error = await errorOf(openFile(file, readOnly))
          assert.ok(error instanceof ConnectionError, String(error))
          assert.equal(
            error.message.replaceAll(file, "FILE"),
            "FILE is in WAL mode: to read it, SQLite needs two files beside it, which end with -wal and -shm, and it can neither open nor create them. Get the right to write in that folder, or copy the file to another one, together with its -wal file if there is one.",
          )
        }
      })
    })
  }

  if (closes) {
    test("can be read when both files are there", async () => {
      await inClosedFolder(["-wal", "-shm"], async (file) => {
        const connection = await openFile(file, true)
        const [result] = await connection.query("SELECT count(*) FROM t")
        assert.equal(result?.rows[0]?.[0], "3")
        await connection.close()
      })
    })
  }

  test("is told from the other files that cannot be opened", async () => {
    await withFolder(async (folder) => {
      const wal = newFile(folder)
      const plain = newFile(folder, `plain ${fileName}`)
      for (const [file, mode] of [
        [wal, "WAL"],
        [plain, "DELETE"],
      ] as const) {
        const writer = await openFile(file)
        await writer.query(`PRAGMA journal_mode = ${mode}; ${setup}`)
        await writer.close()
      }
      same(
        [lacksLog(14, wal), lacksLog(1544, wal), lacksLog(8, wal), lacksLog(14, plain)],
        [true, true, false, false],
      )
      assert.equal(lacksLog(14, join(folder, "missing.db")), false)
    })
  })
})

test("the limit on attached files is checked on SQLite, whatever the version of Node", async () => {
  await withFolder(async (folder) => {
    const url = `${pathToFileURL(newFile(folder)).href}?mode=ro`
    const held = openToRead(url, 100)
    const free = new DatabaseSync(url, { readOnly: true })
    same([isHeld(held), isHeld(free)], [true, false])
    held.close()
    free.close()
  })
})
