// Saved queries: the `.sql` files under `queries/` in the configuration directory of each scope.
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
import type {
  ConfigProblem,
  Loaded,
  Scope,
  ScopedRef,
  ScopedStore,
  Snippet,
} from "../core/index.ts"
import { writeConfigFile } from "./files.ts"
import type { ConfigLocations } from "./paths.ts"
import { parseSnippetHeader } from "./snippet-header.ts"

/**
 * The snippet files of both scopes. Nothing is kept in memory.
 *
 * `list` returns the snippets of the repository, then those of the user, each sorted by name. A
 * file that cannot be read is only in the problems. `save` writes `text` and nothing else, and
 * refuses a name that would lead out of `queries/` or not exist on another system.
 */
export interface SnippetStore extends ScopedStore<Snippet> {
  /** Reads one snippet again. Null when it does not exist, or cannot be read. */
  read(ref: ScopedRef): Promise<Loaded<Snippet | null>>
}

const extension = ".sql"
// Windows refuses these in file names, and a repository is shared between systems.
const refusedCharacters = /[<>:"|?*\\]/

/** Opens the snippets of the given configuration directories, which may not exist yet. */
export function createSnippetStore(locations: ConfigLocations): SnippetStore {
  const roots = {
    repo: locations.repository === undefined ? null : join(locations.repository, "queries"),
    user: join(locations.user, "queries"),
  }

  /** Returns the `queries` directory of a scope to write to. */
  function writableRoot(scope: Scope): string {
    const root = scope === "repo" ? roots.repo : roots.user
    if (root === null) {
      throw new Error(
        "There is no .postuisql directory in this repository. Create one, or use the user scope.",
      )
    }
    return root
  }

  return {
    async list() {
      const value: Snippet[] = []
      const problems: ConfigProblem[] = []
      for (const scope of ["repo", "user"] as const) {
        const root = roots[scope]
        if (root === null) {
          continue
        }
        const names: string[] = []
        findSnippets(root, "", [], names, problems)
        for (const name of names.sort(compareNames)) {
          const read = readSnippet(root, { scope, name })
          problems.push(...read.problems)
          if (read.value !== null) {
            value.push(read.value)
          }
        }
      }
      return { value, problems }
    },

    async read(ref) {
      const root = roots[ref.scope]
      return root === null || savedName(root, ref.name) !== ref.name
        ? { value: null, problems: [] }
        : readSnippet(root, ref)
    },

    async save({ scope, name, text }) {
      const root = writableRoot(scope)
      const saved = savedName(root, name)
      if (saved === null) {
        checkNewName(name)
      } else if (saved !== name) {
        throw nameTaken(saved)
      }
      writeConfigFile(fileOf(root, name), text, scope === "repo" ? "repository" : "user")
    },

    async rename({ scope, name: oldName }, name) {
      const root = writableRoot(scope)
      if (savedName(root, oldName) !== oldName) {
        throw new Error(`There is no snippet ${oldName} to rename. It may have been removed.`)
      }
      if (name === oldName) {
        return
      }
      checkNewName(name)
      // Where the case of file names does not count, the snippet itself is found under the new name.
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

    async remove({ scope, name }) {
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

/** Makes the snippet that a text describes, for example to save a new one. */
export function parseSnippet({ scope, name }: ScopedRef, text: string): Snippet {
  return { scope, name, text, ...parseSnippetHeader(text).metadata }
}

/** A folder of the snippet tree. */
export interface SnippetFolder {
  readonly kind: "folder"
  /** The last part of its path. */
  readonly name: string
  /** The path below `queries/`, with `/` between folders. */
  readonly path: string
  readonly children: readonly SnippetNode[]
}

/** A snippet of the snippet tree. */
export interface SnippetLeaf {
  readonly kind: "snippet"
  /** The last part of its name. */
  readonly name: string
  readonly snippet: Snippet
  /** Whether the other scope has the same name. The copy of the repository is the one used. */
  readonly inBothScopes: boolean
}

/** What a folder holds. */
export type SnippetNode = SnippetFolder | SnippetLeaf

/** The tree of each scope. In each folder, folders come first, then names in order. */
export interface SnippetTree {
  readonly repo: readonly SnippetNode[]
  readonly user: readonly SnippetNode[]
}

/** Arranges the snippets that `SnippetStore.list` returns by folder. */
export function snippetTree(snippets: readonly Snippet[]): SnippetTree {
  const repo = snippets.filter((snippet) => snippet.scope === "repo")
  const user = snippets.filter((snippet) => snippet.scope === "user")
  return {
    repo: nodesBelow("", repo, new Set(user.map((snippet) => snippet.name))),
    user: nodesBelow("", user, new Set(repo.map((snippet) => snippet.name))),
  }
}

/** @param prefix the path of the folder with a `/` at the end, or nothing for the top. */
function nodesBelow(
  prefix: string,
  snippets: readonly Snippet[],
  otherScope: ReadonlySet<string>,
): SnippetNode[] {
  const folders = new Map<string, Snippet[]>()
  const leaves: SnippetNode[] = []
  for (const snippet of snippets) {
    const rest = snippet.name.slice(prefix.length)
    const slash = rest.indexOf("/")
    if (slash === -1) {
      const inBothScopes = otherScope.has(snippet.name)
      leaves.push({ kind: "snippet", name: rest, snippet, inBothScopes })
    } else {
      const folder = rest.slice(0, slash)
      const content = folders.get(folder) ?? []
      content.push(snippet)
      folders.set(folder, content)
    }
  }
  const nodes: SnippetNode[] = []
  for (const name of [...folders.keys()].sort(compareNames)) {
    const path = prefix + name
    const children = nodesBelow(`${path}/`, folders.get(name) ?? [], otherScope)
    nodes.push({ kind: "folder", name, path, children })
  }
  return [...nodes, ...leaves.sort((a, b) => compareNames(a.name, b.name))]
}

/**
 * Collects the names of the snippets below a folder. Hidden files and folders are left out.
 *
 * @param prefix the path of the folder below `root` with a `/` at the end, or nothing for the top.
 * @param parents the real paths of the folders above, to stop at a link that leads back to one.
 */
function findSnippets(
  root: string,
  prefix: string,
  parents: string[],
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
      findSnippets(root, `${prefix}${entry}/`, [...parents, realPath], names, problems)
    } else if (entry.endsWith(extension)) {
      names.push(prefix + entry.slice(0, -extension.length))
    }
  }
}

function readSnippet(root: string, { scope, name }: ScopedRef): Loaded<Snippet | null> {
  const file = fileOf(root, name)
  let bytes: Buffer
  try {
    bytes = readFileSync(file)
  } catch (error) {
    return { value: null, problems: [unreadable(file, reasonOf(error))] }
  }
  const text = bytes.toString("utf8")
  // Other encodings would lose characters here, and in the file at the next save.
  if (!Buffer.from(text, "utf8").equals(bytes)) {
    return { value: null, problems: [unreadable(file, "it is not UTF-8 text. Convert it first.")] }
  }
  const { metadata, problems } = parseSnippetHeader(text)
  return {
    value: { scope, name, text, ...metadata },
    problems: problems.map(
      ({ line, key, message }): ConfigProblem => ({
        file,
        line,
        key,
        message: `${file}:${line}: ${message}`,
      }),
    ),
  }
}

function unreadable(file: string, reason: string): ConfigProblem {
  return { file, line: null, key: null, message: `Could not read ${file}: ${reason}` }
}

function fileOf(root: string, name: string): string {
  return join(root, `${name}${extension}`)
}

/**
 * Finds the snippet that the file system opens under a name, and returns its name as it is on the
 * disk: on macOS and Windows `Orders` opens `orders.sql`. Returns null when there is none, or when
 * the name leads out of the directory.
 */
function savedName(root: string, name: string): string | null {
  if (!isInside(name) || kindOf(fileOf(root, name)) !== "file") {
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

function foldCase(text: string): string {
  return text.normalize("NFC").toLowerCase()
}

/** Whether a name stays below `queries/` and is one that `list` shows. */
function isInside(name: string): boolean {
  return (
    !name.includes("\\") && name.split("/").every((part) => part !== "" && !part.startsWith("."))
  )
}

/** Refuses a name that would lead elsewhere, stay hidden, or not exist on another system. */
function checkNewName(name: string): void {
  const reason = refusal(name)
  if (reason !== null) {
    throw new Error(`${name === "" ? "An empty name" : name} cannot be a snippet name. ${reason}`)
  }
}

function refusal(name: string): string | null {
  const parts = name.split("/")
  if (parts.includes("")) {
    return "Write a name, with folders before it if you want: sales/revenue."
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

/** Orders names without regard to case, the same way on every system. */
function compareNames(a: string, b: string): number {
  const [left, right] = [a.toLowerCase(), b.toLowerCase()]
  if (left === right) {
    return a < b ? -1 : Number(a > b)
  }
  return left < right ? -1 : 1
}

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
