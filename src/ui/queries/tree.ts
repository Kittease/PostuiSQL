// The rows of the Queries panel: the folders, the snippets and the reports of each scope.
import { type SnippetNode, snippetTree } from "../../config/snippets.ts"
import {
  type ConfigDirectories,
  type Report,
  type Scope,
  type ScopedRef,
  type Snippet,
  visible,
} from "../../core/index.ts"
import { currentItem, type ListItem, setItems } from "../components/list.ts"
import { endOf } from "../profiles/profile-form.ts"
import type { AppState } from "../state.ts"
import type { QueryEntry } from "./queries.state.ts"

/** The id of a row, which stays the same when the files are read again. */
export function idOf(kind: QueryEntry["kind"], scope: Scope, name: string): string {
  return `${scope}/${kind}/${name}`
}

/** What a row is about, or null when it is gone. */
export function entryOf({ queries }: AppState, { id }: ListItem): QueryEntry | null {
  return queries.entries[queries.list.items.findIndex((item) => item.id === id)] ?? null
}

/** What the cursor of the panel is on, or null when there is nothing. */
export function currentEntry(state: AppState): QueryEntry | null {
  const item = currentItem(state.queries.list)
  return item === undefined ? null : entryOf(state, item)
}

/** The items without those of the user that one of the repository hides. */
function withoutHidden<T extends ScopedRef>(items: readonly T[]): T[] {
  const shared = new Set(items.filter(({ scope }) => scope === "repo").map(({ name }) => name))
  return items.filter(({ scope, name }) => scope === "repo" || !shared.has(name))
}

/** The names that the user scope has. */
function namesOfUser(items: readonly ScopedRef[]): ReadonlySet<string> {
  return new Set(items.filter(({ scope }) => scope === "user").map(({ name }) => name))
}

/** Puts the files that were read in the panel. The cursor and the folds stay. */
export function showTree(
  { queries }: AppState,
  directories: ConfigDirectories,
  snippets: readonly Snippet[],
  reports: readonly Report[],
): void {
  const items: ListItem[] = []
  const entries: (QueryEntry | null)[] = []
  const ownSnippets = namesOfUser(snippets.map(({ scope, name }) => ({ scope, name })))
  const ownReports = namesOfUser(reports.map(({ scope, name }) => ({ scope, name })))

  function add(entry: QueryEntry, label: string, depth: number): void {
    const { kind, scope, name } = entry
    items.push({
      id: idOf(kind, scope, name),
      label: visible(label),
      kind: kind === "folder" ? "branch" : "item",
      depth,
    })
    entries.push(entry)
  }
  function addNodes(scope: Scope, nodes: readonly SnippetNode[], depth: number): void {
    for (const node of nodes) {
      if (node.kind === "folder") {
        add({ kind: "folder", scope, name: node.path, hidesOther: false }, node.name, depth)
        addNodes(scope, node.children, depth + 1)
      } else {
        const { name } = node.snippet
        const hidesOther = scope === "repo" && ownSnippets.has(name)
        add({ kind: "snippet", scope, name, hidesOther }, node.name, depth)
      }
    }
  }

  const tree = snippetTree(withoutHidden(snippets))
  const listed = withoutHidden(reports)
  for (const scope of ["repo", "user"] as const) {
    const nodes = scope === "repo" ? tree.repo : tree.user
    const scoped = listed.filter((report) => report.scope === scope)
    if (nodes.length === 0 && scoped.length === 0) {
      continue
    }
    const place = scope === "repo" ? endOf(directories.repo ?? "") : "~/.postuisql"
    items.push({ id: scope, label: `${scope}  ${visible(place)}`, kind: "header", depth: 0 })
    entries.push(null)
    addNodes(scope, nodes, 0)
    for (const { name } of scoped) {
      const hidesOther = scope === "repo" && ownReports.has(name)
      add({ kind: "report", scope, name, hidesOther }, name, 0)
    }
  }
  queries.status = "ready"
  queries.snippets = snippets
  queries.reports = reports
  queries.entries = entries
  setItems(queries.list, items)
}
