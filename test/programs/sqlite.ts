// What node:sqlite gives, natively and with Node. A trial for TSQL-147, that nothing in src/ uses.
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { pathToFileURL } from "node:url"

const directory = mkdtempSync(join(tmpdir(), "postuisql-sqlite-"))
const file = join(directory, "shop é #1.db")

/** An error of SQLite has its text, and its code with the details. */
interface SqliteError extends Error {
  readonly code?: string
  readonly errcode?: number
}

function show(value: unknown): string {
  return value instanceof Uint8Array ? `blob ${[...value].join(" ")}` : `${typeof value} ${value}`
}

/** Prints the answer or the error, without what changes from one run to another. */
function attempt(name: string, run: () => string): void {
  let said: string
  try {
    said = run()
  } catch (error) {
    const { message, code, errcode } = error as SqliteError
    said = `ERROR ${message} (${code} ${errcode})`
  }
  console.log(`${name}: ${said}`.replaceAll(directory, "DIR").replaceAll("\\", "/"))
}

function rows(db: DatabaseSync, sql: string, ...values: (string | bigint | number | null)[]) {
  const statement = db.prepare(sql)
  statement.setReturnArrays(true)
  statement.setReadBigInts(true)
  return (statement.all(...values) as unknown as unknown[][])
    .map((row) => row.map(show).join(", "))
    .join("; ")
}

/** The URL of a file with a mode: `rw` does not create the file, which a path alone does. */
function withMode(path: string, mode: string): string {
  return `${pathToFileURL(path).href}?mode=${mode}`
}

console.log("--- values, columns and errors")
const db = new DatabaseSync(file)
// RETURNING needs SQLite 3.35.
attempt("version", () => {
  const [, minor = "0"] = rows(db, "SELECT sqlite_version()").split(".")
  return Number(minor) >= 35 ? "3.35 or later" : `too old: 3.${minor}`
})
db.exec("CREATE TABLE t (id INTEGER PRIMARY KEY, v, n TEXT NOT NULL DEFAULT 'x')")
const insert = db.prepare("INSERT INTO t (v) VALUES (?) RETURNING id, typeof(v), v")
insert.setReturnArrays(true)
insert.setReadBigInts(true)
for (const value of [
  null,
  9223372036854775807n,
  1.5,
  3,
  "é漢😀\u0000b",
  new Uint8Array([0, 255]),
]) {
  attempt(`insert ${typeof value}`, () =>
    (insert.all(value) as unknown as unknown[][]).map((row) => row.map(show).join(", ")).join("; "),
  )
}
attempt("columns", () =>
  db
    .prepare("SELECT t.id AS a, v, id + 1, n FROM t")
    .columns()
    .map((c) => `${c.name} from ${c.database}.${c.table}.${c.column} ${c.type}`)
    .join("; "),
)
attempt("two columns with one name", () => rows(db, "SELECT 1 AS a, 2 AS a"))
attempt("only the first statement runs", () => rows(db, "SELECT 1; SELECT 2"))
attempt("syntax", () => rows(db, "SELEC 1"))
attempt("constraint", () => rows(db, "INSERT INTO t (n) VALUES (?)", null))
attempt("a file that is not there", () =>
  String(new DatabaseSync(withMode(join(directory, "typo.db"), "rw"))),
)
writeFileSync(join(directory, "text.db"), "This is not a database. ".repeat(50))
const text = new DatabaseSync(join(directory, "text.db"))
attempt("a file that is something else", () => rows(text, "SELECT * FROM t"))
text.close()
attempt("a file with its mode", () => {
  const same = new DatabaseSync(withMode(file, "rw"))
  const count = rows(same, "SELECT count(*) FROM t")
  same.close()
  return count
})
db.close()

const other = join(directory, "other.db")
const target = new DatabaseSync(other)
target.exec("CREATE TABLE o (a)")
target.close()
const made = ["new.db", "copy.db", "copy2.db"].map((name) => join(directory, name))
const writes = [
  "INSERT INTO t (v) VALUES (1)",
  "UPDATE t SET v = 1",
  "DELETE FROM t",
  "CREATE TABLE z (a)",
  "PRAGMA query_only = 0",
  "PRAGMA writable_schema = 1",
  "PRAGMA user_version = 5",
  "PRAGMA journal_mode = WAL",
  "VACUUM",
  `ATTACH '${other}' AS o1`,
  "INSERT INTO o1.o VALUES (1)",
  `ATTACH '${withMode(other, "rwc")}' AS o2`,
  "INSERT INTO o2.o VALUES (1)",
  `ATTACH '${made[0]}' AS o3`,
  "CREATE TABLE o3.a (b)",
  `VACUUM INTO '${made[1]}'`,
  `VACUUM main INTO '${withMode(made[2] ?? "", "rwc")}'`,
  "SELECT load_extension('x')",
  "SELECT writefile('x', 'y')",
  "BEGIN IMMEDIATE",
  "INSERT INTO t (v) VALUES (1)",
  "COMMIT",
  "CREATE TEMP TABLE only_in_memory (a)",
  "SELECT count(*) FROM t",
]

/** Tries every statement on a read-only connection, then tells what changed on the disk. */
function guard(name: string, open: () => DatabaseSync): void {
  console.log(`--- ${name}`)
  const before = [file, other].map((path) => readFileSync(path))
  const readOnly = open()
  for (const sql of writes) {
    attempt(sql.replaceAll(pathToFileURL(directory).href, "URL"), () => rows(readOnly, sql))
  }
  readOnly.close()
  const same = [file, other].every((path, index) => before[index]?.equals(readFileSync(path)))
  const files = made.filter((path) => existsSync(path)).length
  console.log(`${name}: files ${same ? "unchanged" : "CHANGED"}, ${files} files written`)
  for (const path of made) {
    rmSync(path, { force: true })
  }
}

guard("SQLITE_OPEN_READONLY alone", () => new DatabaseSync(file, { readOnly: true }))
guard("and no attached database", () => {
  return new DatabaseSync(file, { readOnly: true, limits: { attach: 0 } })
})
guard("and an authorizer that refuses ATTACH", () => {
  const readOnly = new DatabaseSync(file, { readOnly: true })
  readOnly.setAuthorizer((action) => (action === 24 ? 1 : 0))
  return readOnly
})

console.log("--- read-only, in WAL mode")
const wal = new DatabaseSync(file)
attempt("journal", () => rows(wal, "PRAGMA journal_mode = WAL"))
rows(wal, "INSERT INTO t (v) VALUES (?)", "in the log")
const reader = new DatabaseSync(file, { readOnly: true, limits: { attach: 0 } })
attempt("read with a writer", () => rows(reader, "SELECT v FROM t ORDER BY id DESC LIMIT 1"))
attempt("write with a writer", () => rows(reader, "DELETE FROM t"))
reader.close()
wal.close()
attempt("read alone", () => {
  const alone = new DatabaseSync(file, { readOnly: true, limits: { attach: 0 } })
  const count = rows(alone, "SELECT count(*) FROM t")
  alone.close()
  return count
})
// On Windows, scriptc 0.6.0 cannot delete a folder that holds a name outside of ASCII: EIO. A
// read-only connection also leaves the -wal and -shm files, which have that name.
for (const [index, name] of readdirSync(directory).entries()) {
  renameSync(join(directory, name), join(directory, `${index}`))
}
rmSync(directory, { recursive: true, force: true, maxRetries: 5 })
