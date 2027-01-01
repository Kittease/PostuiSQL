// How a SQLite file is named in a profile, in its form, in a URL and on the command line.
import { statSync } from "node:fs"
import { resolve } from "node:path"
import { readStart } from "../../config/disk.ts"
import { expandHome, systemEnvironment } from "../../config/paths.ts"
import { fileTarget } from "../../core/profile.ts"
import type { ProfileRules, UnsavedServer, UrlFields } from "../../core/profile-rules.ts"

/** The id of the engine. */
export const sqliteId = "sqlite"

/** What every database starts with, except an empty file: https://sqlite.org/fileformat.html. */
const magic = "SQLite format 3\0"

function resolvePath(path: string, directory?: string): string {
  const environment = systemEnvironment()
  return resolve(directory ?? environment.cwd, expandHome(environment, path))
}

function isDatabase(path: string): boolean {
  try {
    const entry = statSync(path, { throwIfNoEntry: false })
    if (entry?.isFile() !== true) {
      return false
    }
    return (
      entry.size === 0 || Buffer.from(readStart(path, magic.length)).toString("latin1") === magic
    )
  } catch {
    return false
  }
}

/**
 * The path in a URL: all that follows `sqlite:` or `sqlite://`, as it is written. Nothing is decoded,
 * since `%20`, `#` and `?` can be in the name of a file. `sqlite:///data/notes.db` and
 * `sqlite:///C:/data/notes.db` have a whole path. Throws when there is none.
 */
export function pathOfUrl(url: string, platform: NodeJS.Platform): string {
  const text = url.trim().replace(/^[a-z]+:(?:\/\/)?/i, "")
  const path = platform === "win32" ? text.replace(/^\/(?=[a-z]:)/i, "") : text
  if (path === "") {
    throw new Error("The URL names no file. Write its path after the colon, as in sqlite:notes.db.")
  }
  if (path.toLowerCase() === ":memory:") {
    throw new Error(
      "A database in memory would be empty, and lost at the end. Give the path of a SQLite file, as in sqlite:notes.db.",
    )
  }
  return path
}

function readUrl(url: string, directory?: string): UnsavedServer {
  const path = resolvePath(pathOfUrl(url, process.platform), directory)
  return { target: fileTarget(sqliteId, path, false), password: null, options: {}, warnings: [] }
}

function readUrlFields(url: string): UrlFields {
  return {
    host: "",
    port: 0,
    database: resolvePath(pathOfUrl(url, process.platform)),
    user: "",
    password: null,
    sslMode: "disable",
    sslRootCert: null,
    left: [],
    warnings: [],
  }
}

/** The rules of `sqliteEngine`. */
export const sqliteProfile: ProfileRules = {
  fields: ["path"],
  defaultPort: null,
  urlSchemes: [sqliteId],
  files: {
    resolve: resolvePath,
    isDatabase,
    isNamedAsOne: (text) => /\.(?:db3?|sqlite3?)$/i.test(text),
  },
  readUrl: (url, _system, directory) => readUrl(url, directory),
  readUrlFields: (url) => readUrlFields(url),
  // Nobody asks for one: `fields` has no password.
  passwordHelp: "A SQLite file has no password.",
  passwordElsewhere: "A SQLite file has no password.",
  passwordPlace: (source) => source,
}
