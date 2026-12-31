// Looks for the rows a foreign key can point to while the value of its cell is typed. The keys never
// wait for it: the server is asked once nothing was typed for a moment, and what it was asked before
// is cancelled.
import { isCancelled, RefusedError, visible } from "../../core/index.ts"
import { findReferencedRows, type Reference } from "../../db/referenced-rows.ts"
import { engineOf } from "../../engines/index.ts"
import { notify } from "../actions.ts"
import type { App } from "../panel.ts"
import type { CellEditor } from "./cell-editor.ts"

/** How long nothing is typed before the rows are read. */
export const searchDelayMs = 150

/** The longest the server may look for them, since most tables answer much faster. */
const searchLimitMs = 10_000

/** Updates the list after the text of the cell changed, and looks for rows when it needs some. */
export function followCellText(app: App, editor: CellEditor): void {
  const { suggestions, text } = editor
  const { reference } = suggestions
  suggestions.cancelSearch()
  suggestions.follow(text)
  if (reference === null || suggestions.failed) {
    return
  }
  const controller = new AbortController()
  const stopWaiting = app.services.clock.after(searchDelayMs, () => {
    app.run(() => search(app, editor, reference, controller.signal))
  })
  suggestions.searchWith(() => {
    stopWaiting()
    controller.abort()
  })
}

async function search(
  { state, redraw }: App,
  editor: CellEditor,
  reference: Reference,
  signal: AbortSignal,
): Promise<void> {
  const { suggestions, text } = editor
  const { connection } = state.session
  if (connection === null) {
    return
  }
  suggestions.notice = null
  suggestions.searching = true
  // A count of the rows on the screen can take long, and would keep the connection.
  state.grid?.stopCounting()
  redraw()
  const wanted = text.trim()
  const name = visible(reference.relation.name)
  try {
    const { dialect } = engineOf(connection.target)
    const rows = await findReferencedRows(connection, reference, wanted, dialect, {
      signal,
      timeoutMs: searchLimitMs,
    })
    if (!signal.aborted) {
      suggestions.receive(rows, wanted)
      if (suggestions.items.length > 0) {
        // The text was refused before the rows it stands for were known.
        editor.problem = null
      }
    }
  } catch (error) {
    if (signal.aborted || isCancelled(error)) {
      return
    }
    if (error instanceof RefusedError && connection.transactionState !== "idle") {
      // It is the user's, which this must not join: cancelling would break it.
      suggestions.notice = `The rows of ${name} are not suggested while a transaction is open.`
      return
    }
    suggestions.failed = true
    const reason = error instanceof Error ? error.message : String(error)
    notify(state, `The rows of ${name} are not suggested: ${reason}`, "warning")
  } finally {
    if (!signal.aborted) {
      suggestions.searching = false
    }
  }
}
