// Adding and deleting rows of the grid. Nothing is written to the database: a new row and a deletion
// go into the queue of changes.
import type { Assignment, OriginalValue, Relation, Row, TypeRegistry } from "../../core/index.ts"
import { engineOf, typesOf } from "../../engines/index.ts"
import { notify } from "../actions.ts"
import { busy } from "../busy.ts"
import { mayEdit } from "../capability.ts"
import { explainNoCatalog } from "../cell-editor/cell-editor.ts"
import type { CopiedRows } from "../copy/copy.state.ts"
import { type Grid, maxRange } from "../grid/grid.ts"
import type { NewRowSpot } from "../grid/new-rows.ts"
import type { App } from "../panel.ts"
import { type RowSource, storedRow } from "../queue/projection.ts"
import { lockOfValues } from "../queue/value-lock.ts"
import { rowTargetOf } from "../run/rows.ts"
import type { AppState } from "../state.ts"

/** The table that rows are added to and deleted from. */
interface Target {
  readonly grid: Grid
  readonly source: RowSource
  readonly table: Relation
  readonly types: TypeRegistry
}

/** Finds the table of the rows on the screen, or tells why they cannot be added or deleted. */
function targetOf(state: AppState): Target | null {
  const { grid, session, schema } = state
  if (grid === null || !mayEdit(state)) {
    return null
  }
  if (grid.isCounting) {
    notify(state, "Wait until the rows are counted.", "warning")
    return null
  }
  if (schema.snapshot === null || session.connection === null) {
    notify(state, explainNoCatalog(state), "warning")
    return null
  }
  const { source, table, lock } = rowTargetOf(
    grid.fields,
    grid.source.sql,
    schema.snapshot,
    engineOf(session.connection.target),
  )
  if (!mayEdit(state, lock) || source === null || table === null) {
    return null
  }
  return { grid, source, table, types: typesOf(session.connection) }
}

const tooManyRows = "Too many rows: add at most 10,000 at once."

/** Queues new rows, each one as a step that can be undone, and shows them at a place. */
function addRows(
  { queue }: AppState,
  { grid, source }: Target,
  rows: readonly (readonly Assignment[])[],
  spot: NewRowSpot,
): void {
  const ids = rows.map((values) => queue.insert(source.relation, values).id)
  grid.placeNewRows(ids, spot)
}

/** Queues that many new rows above the cursor, with the default of every column. */
export function insertRows({ state }: App, count: number): void {
  const target = targetOf(state)
  if (target === null) {
    return
  }
  if (count > maxRange) {
    notify(state, tooManyRows, "warning")
    return
  }
  const rows = Array.from({ length: count }, (): readonly Assignment[] => [])
  addRows(state, target, rows, target.grid.spot("above"))
}

/**
 * Queues the deletion of the selected rows, or of `count` rows from the cursor when none is selected.
 * A new row leaves the queue instead. Each row is a step that can be undone.
 */
export function deleteRows(app: App, count: number): void {
  const { state } = app
  const target = targetOf(state)
  if (target === null) {
    return
  }
  const { grid } = target
  if (grid.selectedCount > 0) {
    if (grid.selectedCount > maxRange) {
      notify(state, "Too many rows: delete at most 10,000 at once.", "warning")
      return
    }
    const rows = grid.selectedInMemory()
    if (rows !== null) {
      queueDeletions(
        state,
        target,
        rows.map(({ row }) => row),
        0,
      )
      grid.clearSelection()
      return
    }
    readThenDelete(
      app,
      target,
      (signal) => grid.selectedRows(signal),
      0,
      () => grid.clearSelection(),
    )
    return
  }
  if (count > maxRange) {
    notify(state, "Too many rows: delete at most 10,000 at once.", "warning")
    return
  }
  const { newRows, indexes } = grid.linesFromCursor(count)
  for (const id of newRows) {
    state.queue.drop(id)
  }
  const rows: Row[] = []
  for (const index of indexes) {
    const row = grid.rowAt(index)
    if (row !== undefined) {
      rows.push(row)
    }
  }
  if (rows.length === indexes.length) {
    queueDeletions(state, target, rows, newRows.length)
  } else {
    readThenDelete(app, target, (signal) => grid.readRows(indexes, signal), newRows.length)
  }
}

/** Deletes rows that are not all in memory, unless they left the screen while they were read. */
function readThenDelete(
  app: App,
  target: Target,
  read: (signal: AbortSignal) => Promise<readonly { readonly row: Row }[]>,
  dropped: number,
  after: () => void = () => {},
): void {
  const { state } = app
  app.run(async () => {
    const found = await busy(app, { label: "Reading the rows to delete" }, read)
    if (!target.grid.isClosed) {
      queueDeletions(
        state,
        target,
        found.map(({ row }) => row),
        dropped,
      )
      after()
    }
  })
}

/** `dropped` is how many new rows the same keys took out of the queue. */
function queueDeletions(
  state: AppState,
  { grid, source, types }: Target,
  rows: readonly Row[],
  dropped: number,
): void {
  let queued = 0
  const locks: string[] = []
  for (const row of rows) {
    const lock = lockOfValues(types, grid.fields, source.columns, row)
    if (lock !== null) {
      locks.push(lock)
      continue
    }
    const stored = storedRow(source, row)
    if (stored !== null && state.queue.delete(stored, originalOf(source, row))) {
      queued++
    }
  }
  const [lock] = locks
  if (lock !== undefined) {
    const which = locks.length === 1 ? "A row was" : `${locks.length} rows were`
    notify(state, `${which} not queued for deletion. ${lock}.`, "warning")
  } else if (queued + dropped === 0) {
    notify(
      state,
      rows.length === 0
        ? "There is no row to delete."
        : rows.length === 1
          ? "This row is already queued for deletion."
          : "These rows are already queued for deletion.",
    )
  }
}

/** The values that were read, for a row that changes elsewhere not to be deleted. */
function originalOf({ columns }: RowSource, row: Row): OriginalValue[] {
  return columns.map(({ column, index }) => ({ column, value: row[index] ?? null }))
}

/**
 * Queues the rows that were copied last as new rows below the cursor, `count` times. Their key and
 * what the server computes get new values.
 */
export function pasteRows(app: App, count: number): void {
  const { state } = app
  const target = targetOf(state)
  if (target === null) {
    return
  }
  const { copy } = state
  // Where the keys were pressed, whatever happens while the rows are read.
  const spot = target.grid.spot("below")
  const { reading } = copy
  if (reading === null) {
    addCopies(state, target, copy.rows, count, spot)
    return
  }
  // The keys came faster than the rows, as `yyp` can.
  app.run(async () => {
    // When they could not be read, the copy says why. The ones before are not what was meant.
    if ((await reading) && !target.grid.isClosed) {
      addCopies(state, target, copy.rows, count, spot)
    }
  })
}

function addCopies(
  state: AppState,
  target: Target,
  copied: CopiedRows | null,
  count: number,
  spot: NewRowSpot,
): void {
  if (copied === null) {
    notify(state, "There are no rows to paste. Copy some with yy first.")
    return
  }
  const { schema, name } = target.table
  const from = copied.sources.find(
    ({ relation }) => relation.schema === schema && relation.name === name,
  )
  if (from === undefined) {
    notify(
      state,
      `Only rows copied from ${schema}.${name}, with their primary key, can be pasted here.`,
      "warning",
    )
    return
  }
  // An outer join has rows without one of this table.
  const rows = copied.rows.filter((row) => storedRow(from, row) !== null)
  if (rows.length * count > maxRange) {
    notify(state, tooManyRows, "warning")
    return
  }
  const values = rows.map((row) => copyOf(row, from, target.table))
  const written = new Set(values[0]?.map(({ column }) => column))
  const columns = from.columns.filter(({ column }) => written.has(column))
  for (const row of rows) {
    const lock = lockOfValues(target.types, copied.fields, columns, row)
    if (lock !== null) {
      notify(state, `The rows were not pasted. ${lock}.`, "warning")
      return
    }
  }
  const all: (readonly Assignment[])[] = []
  for (let copy = 0; copy < count; copy++) {
    for (const one of values) {
      all.push(one)
    }
  }
  addRows(state, target, all, spot)
}

/** The values of a row to put in another one of its table. */
function copyOf(row: Row, { columns }: RowSource, table: Relation): Assignment[] {
  const values: Assignment[] = []
  for (const column of table.columns) {
    const isKey = table.primaryKey?.columns.includes(column.name) === true
    if (isKey || column.generated || column.identity !== null) {
      continue
    }
    const index = columns.find((one) => one.column === column.name)?.index
    if (index !== undefined) {
      const value = row[index] ?? null
      values.push({ column: column.name, to: { kind: "value", value } })
    }
  }
  return values
}
