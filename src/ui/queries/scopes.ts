// Where a snippet or a report is saved, and what a name that both scopes have means.
import { type Scope, visible } from "../../core/index.ts"
import { confirm } from "../components/dialog.ts"
import type { App } from "../panel.ts"
import type { AppState } from "../state.ts"

/**
 * The scope to suggest for something new. A repository that has nothing yet is not a reason to
 * create a directory in it.
 */
export function usualScope({ queries, profiles }: AppState): Scope {
  const isShared =
    queries.snippets.some(({ scope }) => scope === "repo") ||
    queries.reports.some(({ scope }) => scope === "repo") ||
    profiles.items.some(({ scope }) => scope === "repo")
  return isShared ? "repo" : "user"
}

/** Whether a scope has a snippet or a report of that name. */
export function hasName(
  { queries }: AppState,
  kind: "snippet" | "report",
  scope: Scope,
  name: string,
): boolean {
  return kind === "snippet"
    ? queries.snippets.some((snippet) => snippet.scope === scope && snippet.name === name)
    : queries.reports.some((report) => report.scope === scope && report.name === name)
}

/** Warns when the other scope has the same name. Returns whether to go on. */
export async function acceptsTwin(
  app: App,
  kind: "snippet" | "report",
  scope: Scope,
  name: string,
): Promise<boolean> {
  if (!hasName(app.state, kind, scope === "repo" ? "user" : "repo", name)) {
    return true
  }
  const [other, hidden] =
    scope === "repo" ? ["Your home directory", "that one"] : ["The repository", "this one"]
  return confirm(app, {
    title: `Two ${kind}s with the same name`,
    message: `${other} already has a ${kind} named ${visible(name)}. The one of the repository wins: ${hidden} will not be listed, and commands will not use it.`,
    yes: "Save anyway",
  })
}
