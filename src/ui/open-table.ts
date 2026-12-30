// Opening a table from another panel: its statement goes into the SQL panel.
import { type RelationRef, visible } from "../core/index.ts"
import { focusPanel, notify, openObject } from "./actions.ts"
import { confirm } from "./components/dialog.ts"
import { isModified } from "./editor/editor.ts"
import type { App } from "./panel.ts"
import { closeResults } from "./run/run.ts"

/** Opens a table in place of what is open, unless the user keeps the statement they typed. */
export async function openTable(app: App, { schema, name }: RelationRef): Promise<void> {
  const { state } = app
  if (isModified(state.editor)) {
    const agreed = await confirm(app, {
      title: `Open ${visible(name)}`,
      message: "Replace the statement in the SQL panel? What you typed there will be lost.",
      yes: "Replace",
      danger: true,
    })
    if (!agreed) {
      return
    }
  }
  closeResults(app)
  openObject(state, { kind: "table", relation: { schema, name } })
  focusPanel(state, "sql")
  notify(state, `Run the statement to see the rows of ${visible(`${schema}.${name}`)}.`)
}
