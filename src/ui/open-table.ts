// Opening something from another panel: its statement goes into the SQL panel. That of a table runs
// at once, to show its rows.
import { type RelationRef, visible } from "../core/index.ts"
import { focusPanel, notify, openObject } from "./actions.ts"
import { confirm } from "./components/dialog.ts"
import { isModified } from "./editor/editor.ts"
import type { App } from "./panel.ts"
import { closeResults, runOpened } from "./run/run.ts"

/** Asks before the statement that was typed in the SQL panel is replaced by `name`. */
export async function mayReplaceStatement(app: App, name: string): Promise<boolean> {
  return (
    !isModified(app.state.editor) ||
    confirm(app, {
      title: `Open ${visible(name)}`,
      message: "Replace the statement in the SQL panel? What you typed there will be lost.",
      yes: "Replace",
      danger: true,
    })
  )
}

/** Opens a table in place of what is open, unless the user keeps the statement they typed. */
export async function openTable(app: App, { schema, name }: RelationRef): Promise<void> {
  const { state } = app
  if (!(await mayReplaceStatement(app, name))) {
    return
  }
  if (state.run.running) {
    const message = "A statement is still running. Cancel it first, or wait for it to end."
    notify(state, message, "warning")
    return
  }
  closeResults(app)
  openObject(state, { kind: "table", relation: { schema, name } })
  focusPanel(state, "results")
  runOpened(app)
}
