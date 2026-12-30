// The files of one kind, such as snippets, in the configuration directory of each scope. An item is
// named by the path of its file below its folder, without the extension.
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs"
import { dirname, join } from "node:path"
import type { ConfigDirectories, ConfigProblem, Scope } from "../core/index.ts"
import { writeConfigFile } from "./files.ts"
import type { ConfigLocations } from "./paths.ts"

/** What tells one kind of files from another. */
export interface FileKind {
  /** The folder that holds them in each configuration directory. */
  readonly folder: string
  /** With its dot. */
  readonly extension: string
  /** What messages call an item. */
  readonly noun: string
  /** Whether items can be in sub-folders. Those of the other kinds are not listed. */
  readonly nested: boolean
}

/** The content of a file, or why there is none. Both are null when the file does not exist. */
export interface FileContent {
  readonly file: string
  readonly text: string | null
  readonly problem: ConfigProblem | null
}

/** An item and the content of its file. */
export interface ScopedFile {
  readonly scope: Scope
  readonly name: string
  readonly content: FileContent
}

/**
 * Reads and writes the files of one kind. Nothing is kept in memory.
 *
 * Items are named by two arguments and not by a `ScopedRef`: scriptc warns when a whole report or
 * snippet is passed as one, since it copies it.
 */
export interface ScopedFiles {
  /**
   * The names of a scope, sorted. A folder that cannot be read is added to `problems`. Hidden files
   * and folders are left out.
   */
  names(scope: Scope, problems: ConfigProblem[]): string[]
  /** Reads the items that `names` returns, those of the repository first. */
  readAll(problems: ConfigProblem[]): ScopedFile[]
  read(scope: Scope, name: string): FileContent
  /** Refuses a name that would lead out of the folder or not exist on another system. */
  write(scope: Scope, name: string, text: string): void
  /** Throws when there is no such item, or when the new name is refused or taken. */
  rename(scope: Scope, oldName: string, name: string): void
  /** Does nothing when there is no such item. */
  remove(scope: Scope, name: string): void
}

// Windows refuses these in file names, and a repository is shared between systems.
const refusedCharacters = /[<>:"|?*\\]/

/** Opens the files of a kind. The configuration directories may not exist yet. */
export function createScopedFiles(locations: ConfigLocations, kind: FileKind): ScopedFiles {
  const roots = {
    repo: locations.repo === undefined ? null : join(locations.repo, kind.folder),
    user: join(locations.user, kind.folder),
  }
  const { extension, noun } = kind

  /** Returns the folder of a scope to write to. */
  function writableRoot(scope: Scope): string {
    const root = scope === "repo" ? roots.repo : roots.user
    if (root === null) {
      throw new Error(
        "There is no repository in the home directory. Use the user scope, or open PostuiSQL in the directory of a project.",
      )
    }
    return root
  }

  function fileOf(root: string, name: string): string {
    return join(root, `${name}${extension}`)
  }

  /**
   * Finds the item that the file system opens under a name, and returns its name as it is on the
   * disk: on macOS and Windows `Orders` opens `orders.sql`. Returns null when there is none, or
   * when the name leads out of the directory.
   */
  function savedName(root: string, name: string): string | null {
    const isListed = isInside(name) && (kind.nested || !name.includes("/"))
    if (!isListed || kindOf(fileOf(root, name)) !== "file") {
      return null
    }
    const found: string[] = []
    let directory = root
    for (const part of `${name}${extension}`.split("/")) {
      const entries = readdirSync(directory)
      const same = (entry: string) => foldCase(entry) === foldCase(part)
      const entry = entries.includes(part) ? part : (entries.find(same) ?? part)
      found.push(entry)
      directory = join(directory, entry)
    }
    return found.join("/").slice(0, -extension.length)
  }

  /** Refuses a name that would lead elsewhere, stay hidden, or not exist on another system. */
  function checkNewName(name: string): void {
    const reason = refusal(name, kind)
    if (reason !== null) {
      throw new Error(`${name === "" ? "An empty name" : name} cannot be a ${noun} name. ${reason}`)
    }
  }

  function namesOf(scope: Scope, problems: ConfigProblem[]): string[] {
    const root = roots[scope]
    const names: string[] = []
    if (root !== null) {
      findNames(root, "", [], kind, names, problems)
    }
    return names.sort(compareNames)
  }

  return {
    names: namesOf,

    readAll(problems) {
      const items: ScopedFile[] = []
      for (const scope of ["repo", "user"] as const) {
        const root = roots[scope]
        if (root !== null) {
          for (const name of namesOf(scope, problems)) {
            items.push({ scope, name, content: readText(fileOf(root, name)) })
          }
        }
      }
      return items
    },

    read(scope, name) {
      const root = roots[scope]
      if (root === null || savedName(root, name) !== name) {
        return { file: root === null ? "" : fileOf(root, name), text: null, problem: null }
      }
      return readText(fileOf(root, name))
    },

    write(scope, name, text) {
      const root = writableRoot(scope)
      const saved = savedName(root, name)
      if (saved === null) {
        checkNewName(name)
      } else if (saved !== name) {
        throw nameTaken(saved)
      }
      writeConfigFile(fileOf(root, name), text, scope)
    },

    rename(scope, oldName, name) {
      const root = writableRoot(scope)
      if (savedName(root, oldName) !== oldName) {
        throw new Error(`There is no ${noun} ${oldName} to rename. It may have been removed.`)
      }
      if (name === oldName) {
        return
      }
      checkNewName(name)
      // Where the case of file names does not count, the item itself is found under the new name.
      const taken = savedName(root, name)
      if (taken !== null && taken !== oldName) {
        throw nameTaken(taken)
      }
      const file = fileOf(root, name)
      try {
        mkdirSync(dirname(file), { recursive: true, mode: scope === "user" ? 0o700 : 0o777 })
        renameSync(fileOf(root, oldName), file)
      } catch (error) {
        throw new Error(`Could not rename ${oldName} to ${name}: ${reasonOf(error)}`, {
          cause: error,
        })
      }
    },

    remove(scope, name) {
      const root = roots[scope]
      if (root === null || savedName(root, name) !== name) {
        return
      }
      try {
        rmSync(fileOf(root, name), { force: true })
      } catch (error) {
        throw new Error(`Could not remove ${name}: ${reasonOf(error)}`, { cause: error })
      }
    },
  }
}

/** The path of the file that an item is saved in. The same as in the problems of its store. */
export function pathOfItem(
  { user, repo }: ConfigDirectories,
  kind: FileKind,
  scope: Scope,
  name: string,
): string {
  const directory = scope === "repo" && repo !== null ? repo : user
  return join(directory, kind.folder, `${name}${kind.extension}`)
}

/** Whether a name stays below its folder and is not hidden. */
export function isInside(name: string): boolean {
  return (
    !name.includes("\\") && name.split("/").every((part) => part !== "" && !part.startsWith("."))
  )
}

/** Orders names without regard to case, the same way on every system. */
export function compareNames(a: string, b: string): number {
  const [left, right] = [a.toLowerCase(), b.toLowerCase()]
  if (left === right) {
    return a < b ? -1 : Number(a > b)
  }
  return left < right ? -1 : 1
}

/**
 * Collects the names of the items below a folder.
 *
 * @param prefix the path of the folder below `root` with a `/` at the end, or nothing for the top.
 * @param parents the real paths of the folders above, to stop at a link that leads back to one.
 */
function findNames(
  root: string,
  prefix: string,
  parents: string[],
  kind: FileKind,
  names: string[],
  problems: ConfigProblem[],
): void {
  const directory = join(root, prefix)
  if (kindOf(directory) !== "directory") {
    return
  }
  let entries: string[]
  let realPath: string
  try {
    realPath = realpathSync(directory)
    entries = readdirSync(directory)
  } catch (error) {
    problems.push(unreadable(directory, reasonOf(error)))
    return
  }
  if (parents.includes(realPath)) {
    return
  }
  for (const entry of entries) {
    if (entry.startsWith(".")) {
      continue
    }
    if (kindOf(join(directory, entry)) === "directory") {
      if (kind.nested) {
        findNames(root, `${prefix}${entry}/`, [...parents, realPath], kind, names, problems)
      }
    } else if (entry.endsWith(kind.extension)) {
      names.push(prefix + entry.slice(0, -kind.extension.length))
    }
  }
}

function readText(file: string): FileContent {
  let bytes: Buffer
  try {
    bytes = readFileSync(file)
  } catch (error) {
    return { file, text: null, problem: unreadable(file, reasonOf(error)) }
  }
  const text = bytes.toString("utf8")
  // Other encodings would lose characters here, and in the file at the next save.
  if (!Buffer.from(text, "utf8").equals(bytes)) {
    const problem = unreadable(file, "it is not UTF-8 text. Convert it first.")
    return { file, text: null, problem }
  }
  return { file, text, problem: null }
}

function unreadable(file: string, reason: string): ConfigProblem {
  return { file, line: null, key: null, message: `Could not read ${file}: ${reason}` }
}

function foldCase(text: string): string {
  return text.normalize("NFC").toLowerCase()
}

function refusal(name: string, { extension, nested, noun }: FileKind): string | null {
  const parts = name.split("/")
  if (!nested && parts.length > 1) {
    return `A ${noun} is not kept in a folder. Leave out the /.`
  }
  if (parts.includes("")) {
    return nested
      ? "Write a name, with folders before it if you want: sales/revenue."
      : "Write a name, such as sales-dashboard."
  }
  if (parts.some((part) => part.startsWith("."))) {
    return "A name or a folder cannot start with a dot."
  }
  if (refusedCharacters.test(name) || [...name].some((character) => character < " ")) {
    return 'Leave out control characters and < > : " | ? * \\'
  }
  if (parts.some((part) => part.trim() !== part || part.endsWith("."))) {
    return "A name or a folder cannot start or end with a space, or end with a dot."
  }
  if (name.toLowerCase().endsWith(extension)) {
    return `Leave out ${extension}: it is added to the file.`
  }
  return null
}

function nameTaken(name: string): Error {
  return new Error(`The name ${name} is already used. Choose another one.`)
}

function kindOf(path: string): "file" | "directory" | null {
  try {
    const status = statSync(path)
    return status.isDirectory() ? "directory" : "file"
  } catch {
    return null
  }
}

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
