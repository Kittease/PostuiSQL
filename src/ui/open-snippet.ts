// Opening a saved query from another panel: its buffer is shown, and its chart appears.
import { type Snippet, snippetText } from "../core/index.ts"
import { splitStatements } from "../sql/statements.ts"
import { focusPanel, notify, openObject, showTab } from "./actions.ts"
import { isBufferOpen } from "./buffers/buffers.ts"
import { dialectOf } from "./engine.ts"
import { wasTyped } from "./filter/typed.ts"
import type { App } from "./panel.ts"
import { runOpened } from "./run/run.ts"

/**
 * Shows a snippet in its own buffer. One with a chart runs at once and shows it, when its text only
 * reads. Any other is left to run, and so is a text that was changed. One that is already open keeps
 * its text and its result.
 */
export function openSnippet(app: App, snippet: Snippet): void {
  const { state } = app
  const { scope, name, chart } = snippet
  if (state.run.running && !isBufferOpen(state, { kind: "snippet", scope, name })) {
    const message = "A statement is still running. Cancel it first, or wait for it to end."
    notify(state, message, "warning")
    return
  }
  openObject(state, { kind: "snippet", scope, name }, snippetText(snippet))
  if (chart === null) {
    focusPanel(state, "sql")
    return
  }
  showTab(state, "chart")
  if (state.run.results.length > 0) {
    focusPanel(state, "results")
    return
  }
  if (wasTyped(state.editor, state.filter, dialectOf(state))) {
    focusPanel(state, "sql")
    return
  }
  // What the buffer has is what would run: the file can have changed since it was opened.
  const statements = splitStatements(state.editor.vim.buffer.text, dialectOf(state))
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
