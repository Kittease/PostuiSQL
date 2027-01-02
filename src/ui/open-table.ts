// Opening a table from another panel: its buffer is shown, and its statement runs to show its rows.
import type { RelationRef } from "../core/index.ts"
import { focusPanel, notify, openObject } from "./actions.ts"
import { isBufferOpen } from "./buffers/buffers.ts"
import { dialectOf } from "./engine.ts"
import { wasTyped } from "./filter/typed.ts"
import type { App } from "./panel.ts"
import { runOpened } from "./run/run.ts"

/**
 * Shows the rows of a table, in its own buffer. They are only read when the buffer has none, and
 * never with a statement that was typed there: it could write.
 */
export function openTable(app: App, { schema, name }: RelationRef): void {
  const { state } = app
  if (state.run.running && !isBufferOpen(state, { kind: "table", relation: { schema, name } })) {
    const message = "A statement is still running. Cancel it first, or wait for it to end."
    notify(state, message, "warning")
    return
  }
  openObject(state, { kind: "table", relation: { schema, name } })
  // A new buffer has no rows either.
  if (state.grid === null && wasTyped(state.editor, state.filter, dialectOf(state))) {
    focusPanel(state, "sql")
    return
  }
  state.tab = "results"
  focusPanel(state, "results")
  // Those of a table that changed are read by the tab, once the catalog has its columns.
  if (state.grid === null && state.run.failure?.outdated !== true) {
    runOpened(app)
  }
}
