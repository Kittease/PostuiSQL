// Opening a saved query from another panel: its text goes into the SQL panel, and its chart appears.
import { type Snippet, snippetSql } from "../core/index.ts"
import { splitStatements } from "../sql/statements.ts"
import { focusPanel, notify, openObject, showTab } from "./actions.ts"
import { mayReplaceStatement } from "./open-table.ts"
import type { App } from "./panel.ts"
import { closeResults, runOpened } from "./run/run.ts"

/**
 * Opens a snippet in place of what is open, unless the user keeps the statement they typed. One
 * with a chart runs at once and shows it, when its text only reads. Any other is left to run.
 */
export async function openSnippet(app: App, snippet: Snippet): Promise<void> {
  const { state } = app
  const { scope, name, chart } = snippet
  if (!(await mayReplaceStatement(app, name))) {
    return
  }
  if (state.run.running) {
    const message = "A statement is still running. Cancel it first, or wait for it to end."
    notify(state, message, "warning")
    return
  }
  const sql = snippetSql(snippet)
  closeResults(app)
  openObject(state, { kind: "snippet", scope, name }, sql)
  if (chart === null) {
    focusPanel(state, "sql")
    return
  }
  showTab(state, "chart")
  const statements = splitStatements(sql)
  if (
    statements.length === 0 ||
    statements.some(({ kind, writes }) => kind !== "select" || writes)
  ) {
    focusPanel(state, "sql")
    notify(state, "This snippet does more than read, so it was not run.", "warning")
    return
  }
  focusPanel(state, "results")
  runOpened(app)
}
