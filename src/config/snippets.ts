// Saved queries: the `.sql` files under `queries/` in the configuration directory of each scope.
import type {
  ConfigProblem,
  Loaded,
  Scope,
  ScopedRef,
  ScopedStore,
  Snippet,
} from "../core/index.ts"
import type { ConfigLocations } from "./paths.ts"
import { compareNames, createScopedFiles, type FileContent, type FileKind } from "./scoped-files.ts"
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

/** Where snippets are kept. */
export const snippetFiles: FileKind = {
  folder: "queries",
  extension: ".sql",
  noun: "snippet",
  nested: true,
}

/** Opens the snippets of the given configuration directories, which may not exist yet. */
export function createSnippetStore(locations: ConfigLocations): SnippetStore {
  const files = createScopedFiles(locations, snippetFiles)
  return {
    async list() {
      const value: Snippet[] = []
      const problems: ConfigProblem[] = []
      for (const { scope, name, content } of files.readAll(problems)) {
        const read = readSnippet(scope, name, content)
        problems.push(...read.problems)
        if (read.value !== null) {
          value.push(read.value)
        }
      }
      return { value, problems }
    },

    async read({ scope, name }) {
      return readSnippet(scope, name, files.read(scope, name))
    },

    async save({ scope, name, text }) {
      files.write(scope, name, text)
    },

    async rename(ref, name) {
      files.rename(ref.scope, ref.name, name)
    },

    async remove({ scope, name }) {
      files.remove(scope, name)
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

function readSnippet(
  scope: Scope,
  name: string,
  { file, text, problem }: FileContent,
): Loaded<Snippet | null> {
  if (text === null) {
    return { value: null, problems: problem === null ? [] : [problem] }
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
