// What links the queue to the rows of the grid: the marks of the rows, and the way from a queued
// change back to its row.
import type { Change, Row } from "../core/index.ts"
import { focusPanel, notify } from "./actions.ts"
import { rowName } from "./changes.ts"
import type { RowGutter } from "./grid/grid.ts"
import { openTable } from "./open-table.ts"
import type { App } from "./panel.ts"
import type { ChangeQueue } from "./queue/model.ts"
import { projectRow, type RowSource, storedRow } from "./queue/projection.ts"
import type { AppState } from "./state.ts"

/** The gutter of a grid whose rows come from `sources`: it marks the rows with a queued change. */
export function queueGutter(
  queue: ChangeQueue,
  sources: readonly RowSource[],
): (index: number, row: Row) => RowGutter {
  return (_index, row) => ({ mark: projectRow(queue, sources, row).mark, selected: false })
}

/** The source of the grid that has the table of a change. */
function sourceOf({ sources }: AppState, { relation }: Change): RowSource | undefined {
  return sources.find(
    (source) =>
      source.relation.schema === relation.schema && source.relation.name === relation.name,
  )
}

/** The index in the grid of the row of a change, or null when it is not in memory. */
function findRow(state: AppState, source: RowSource, change: Change): number | null {
  const { grid, queue } = state
  if (grid === null) {
    return null
  }
  return grid.findRow((row) => {
    const stored = storedRow(source, row)
    return stored !== null && queue.find(stored)?.id === change.id
  })
}

/**
 * Puts the cursor of the grid on the row of a queued change. Opens the table first when the rows
 * on the screen are not its own: they have to be read before the cursor can go there.
 */
export function goToChangedRow(app: App, change: Change): void {
  const { state } = app
  const source = sourceOf(state, change)
  if (state.grid === null || source === undefined) {
    const { schema, name } = change.relation
    app.run(() => openTable(app, { schema, name }))
    return
  }
  state.tab = "results"
  focusPanel(state, "results")
  if (change.kind === "insert") {
    notify(state, "A new row is not among the rows of the table until it is applied.")
    return
  }
  const index = findRow(state, source, change)
  if (index === null) {
    notify(state, `Row ${rowName(change)} is not loaded. Scroll to it.`, "warning")
    return
  }
  state.grid.goToRow(index)
}
