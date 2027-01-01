// How a connection that may only read is kept from writing, and what it says when it refuses. SQLite
// itself refuses: nothing here reads the SQL.
import { DatabaseSync } from "node:sqlite"
import { readStart } from "../../config/disk.ts"

/** What SQLite says when a statement needs to attach a file and there is no room for any. */
const noRoomToAttach = /^too many attached databases - max 0$/

/** `SQLITE_CANTOPEN`. */
const cannotOpen = 14
/** `SQLITE_IOERR_WRITE`, the error of a log that is copied to a file opened to read. */
const cannotWrite = 778
/** `SQLITE_READONLY_DIRECTORY`. */
const readOnlyFolder = 1544
/** `SQLITE_IOERR_LOCK`, the error of the lock that changing the journal mode needs. */
const cannotLock = 3850

/** What to say when `isHeld` is false. */
export function unsafeNode(version: string): string {
  return `Node ${version} cannot keep a SQLite file read-only: a statement could still write another file. Install Node 26, or the latest version of Node 24 (24.15 at least), then try again.`
}

/**
 * Opens a file to read, with no room to attach another one. `VACUUM INTO` attaches the file that it
 * writes, and creates it otherwise, even through a connection that can only read its own file. SQL
 * cannot change that limit.
 *
 * @param url of the file, with `mode=ro`.
 */
export function openToRead(url: string, lockTimeoutMs: number): DatabaseSync {
  return new DatabaseSync(url, { readOnly: true, timeout: lockTimeoutMs, limits: { attach: 0 } })
}

/**
 * Whether a connection has no room to attach a file. Node before 24.15, and 25 before 25.8, ignores
 * the limit without a word. So SQLite is asked, and not the version of Node. It reads the file to
 * answer, and throws when it cannot.
 */
export function isHeld(db: DatabaseSync): boolean {
  try {
    db.exec("ATTACH ':memory:' AS postuisql_probe")
    return false
  } catch (error) {
    if (noRoomToAttach.test((error as Error).message)) {
      return true
    }
    throw error
  }
}

/**
 * What to say of an error that means that only reading is allowed, when SQLite says it in words that
 * nobody would understand. Null for any other error. Only for a connection that `openToRead` opened.
 */
export function refusedWrite(code: number, message: string): string | null {
  if (noRoomToAttach.test(message)) {
    return "ATTACH and VACUUM are refused, since they can write files"
  }
  // `PRAGMA wal_checkpoint` and `PRAGMA journal_mode = DELETE`, in WAL mode: "disk I/O error".
  return code === cannotWrite || code === cannotLock ? "attempt to write a readonly database" : null
}

/**
 * Whether a file could not be read because it is in WAL mode, and the two files that SQLite needs
 * beside it could be neither opened nor created.
 */
export function lacksLog(code: number, file: string): boolean {
  if ((code & 0xff) !== cannotOpen && code !== readOnlyFolder) {
    return false
  }
  try {
    // The version of the format to read it: 2 for WAL. See https://sqlite.org/fileformat.html.
    return readStart(file, 20)[19] === 2
  } catch {
    return false
  }
}
