// What links the queue to the rows of the grid: the marks of the rows, and the way from a queued
// change back to its row.
import type { AppliedChange, Change, Row } from "../core/index.ts"
import { focusPanel, notify } from "./actions.ts"
import { contentOf } from "./buffers/buffers.ts"
import { dropCellEditor } from "./cell-editor/cell-editor.ts"
import { rowName } from "./changes.ts"
import { forgetChartRows } from "./charts/current.ts"
import type { NewRows } from "./grid/new-rows.ts"
import { openTable } from "./open-table.ts"
import type { App } from "./panel.ts"
import type { ChangeQueue } from "./queue/model.ts"
import {
  type ProjectedNewRow,
  type ProjectedRow,
  projectNewRows,
  projectRow,
  type RowSource,
  storedRow,
} from "./queue/projection.ts"
import { closeReport } from "./report/report.state.ts"
import type { AppState } from "./state.ts"

/** What the queue does to the rows of a grid that come from `sources`: their marks and new values. */
export function queuedChanges(
  queue: ChangeQueue,
  sources: readonly RowSource[],
): (row: Row) => ProjectedRow {
  return (row) => projectRow(queue, sources, row)
}

/**
 * The new rows of the queue for the table that a grid shows. `source` gives that table, or null as long
 * as it is not known, and when no row can be added to the result.
 */
export function queuedNewRows(queue: ChangeQueue, source: () => RowSource | null): NewRows {
  return {
    // Nothing is shown before the table is known: that is not the same as an empty queue.
    revision: () => (source() === null ? 0 : queue.revision + 1),
    rows: (): readonly ProjectedNewRow[] => {
      const table = source()
      return table === null ? [] : projectNewRows(queue, table)
    },
  }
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
 * Puts the cursor of the grid on the row of a queued change. Shows the buffer of its table first
 * when the rows on the screen are not its own: they have to be read before the cursor can go there.
 */
export function goToChangedRow(app: App, change: Change): void {
  const { state } = app
  // The rows of a statement can come from the table without any place for its new rows.
  const isHidden = change.kind === "insert" && state.grid?.goToNewRow(change.id) !== true
  if (state.grid === null || sourceOf(state, change) === undefined || isHidden) {
    const { schema, name } = change.relation
    openTable(app, { schema, name })
  }
  const source = sourceOf(state, change)
  const { grid } = state
  if (grid === null || source === undefined) {
    return
  }
  // It hides the rows.
  closeReport(state)
  state.tab = "results"
  focusPanel(state, "results")
  if (change.kind === "insert") {
    grid.goToNewRow(change.id)
    return
  }
  const index = findRow(state, source, change)
  if (index === null) {
    notify(state, `Row ${rowName(change)} is not loaded. Scroll to it.`, "warning")
    return
  }
  grid.goToRow(index)
}

/** A row of the grid once the changes are applied, or null when it was deleted. */
function appliedRow(
  queue: ChangeQueue,
  sources: readonly RowSource[],
  written: ReadonlyMap<string, AppliedChange["row"]>,
  row: Row,
): Row | null {
  const values = [...row]
  for (const source of sources) {
    const stored = storedRow(source, row)
    const change = stored === null ? undefined : queue.find(stored)
    const now = change === undefined ? undefined : written.get(change.id)
    if (now === null) {
      return null
    }
    for (const { column, index } of source.columns) {
      const found = now?.find((one) => one.column === column)
      if (found !== undefined) {
        values[index] = found.value
      }
    }
  }
  return values
}

/**
 * Shows what the server holds after the queue was applied, in every buffer. Call it before the queue is emptied, which
 * tells the rows of the changes.
 */
export function showApplied(state: AppState, applied: readonly AppliedChange[]): void {
  const written = new Map(applied.map(({ changeId, row }) => [changeId, row]))
  // A value being typed would be compared with the row as it was.
  dropCellEditor(state)
  forgetChartRows(state)
  const { queue, buffers } = state
  for (const buffer of buffers.list) {
    const { grid, sources } = contentOf(state, buffer)
    grid?.refresh((row) => appliedRow(queue, sources, written, row))
  }
}
