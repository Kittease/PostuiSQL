import type { ConfigProblem, Report, Scope, Snippet } from "../../core/index.ts"
import { createList, type ListState } from "../components/list.ts"

/** The files are the same whatever is connected. */
export const shared = true

/** What a row of the panel is about. */
export interface QueryEntry {
  readonly kind: "folder" | "snippet" | "report"
  readonly scope: Scope
  /** The name of a snippet or a report, or the path of a folder below `queries/`. */
  readonly name: string
  /** Whether the user has a file of the same name, which is then not listed. */
  readonly hidesOther: boolean
}

/** The saved queries and reports, as the fourth panel shows them. */
export interface QueriesState {
  /** A failed read keeps `ready`, and the tree, once there is one. */
  status: "loading" | "ready" | "failed"
  /** What was read last, in both scopes, hidden files included. */
  snippets: readonly Snippet[]
  reports: readonly Report[]
  /** For each scope a header, then its folders, its snippets and its reports. */
  list: ListState
  /** What each row is about, in the same order: null for a header. */
  entries: readonly (QueryEntry | null)[]
  /** What was wrong in the files. */
  problems: readonly ConfigProblem[]
  /** How many times the files were read or written. What an earlier read gives is dropped. */
  reads: number
  /** Gives up the next look at the files, or null when none is due. */
  stopFollowing: (() => void) | null
}

/** The panel before the files are read. */
export function createQueriesState(): QueriesState {
  return {
    status: "loading",
    snippets: [],
    reports: [],
    list: createList(),
    entries: [],
    problems: [],
    reads: 0,
    stopFollowing: null,
  }
}
