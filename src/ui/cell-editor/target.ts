// Which cells of the grid can be edited, and what is known of each one: the table and the row its
// value is written to, its type, and what the queue already holds for it.
import type {
  CatalogSnapshot,
  Codec,
  Column,
  NewValue,
  RelationRef,
  TypeRegistry,
  Value,
} from "../../core/index.ts"
import {
  analyzeEditability,
  type Editability,
  type EditTarget,
  keyOfRow,
  type Locked,
} from "../../db/editability.ts"
import { engineOf, typesOf } from "../../engines/index.ts"
import type { Grid } from "../grid/grid.ts"
import type { ChangeQueue, NewRowRef, RowRef, StoredRowRef } from "../queue/model.ts"
import type { SourceColumn } from "../queue/projection.ts"
import { lockOfValues } from "../queue/value-lock.ts"
import type { AppState } from "../state.ts"

/** What can be edited in the rows of a grid. */
export interface GridTargets {
  readonly editability: Editability
  readonly snapshot: CatalogSnapshot
  readonly types: TypeRegistry
}

/** A cell that can be edited. */
export interface CellTarget {
  readonly kind: "cell"
  /** The row, which can be a new one that only exists in the queue. */
  readonly row: RowRef
  /** The table that the row is in, or will be. */
  readonly relation: RelationRef
  /** The column of the table, which the query may have named otherwise. */
  readonly column: Column
  readonly codec: Codec
  /** The labels of its enum, or null when its type is another one. */
  readonly labels: readonly string[] | null
  /** The value that was read. Null in a new row. */
  readonly original: Value
  /** What the cell will hold once the queue is applied. */
  readonly current: NewValue
}

/**
 * Finds what can be edited in a grid, with the catalog that the Schema panel read last: once it is
 * refreshed, the answer follows. Returns null as long as there is none.
 */
export function targetsOf(state: AppState, { fields, source }: Grid): GridTargets | null {
  const { snapshot } = state.schema
  const { connection } = state.session
  if (snapshot === null || connection === null) {
    return null
  }
  return {
    editability: analyzeEditability(fields, source.sql, snapshot, engineOf(connection.target)),
    snapshot,
    types: typesOf(connection),
  }
}

function locked(reason: string): Locked {
  return { kind: "locked", reason }
}

/** The column that a cell is written to. */
interface WrittenColumn {
  readonly kind: "column"
  readonly target: EditTarget
  readonly column: Column
  readonly codec: Codec
  readonly labels: readonly string[] | null
}

/** Finds the column that the values of a field are written to, or why they cannot be. */
function columnAt(
  { editability, snapshot, types }: GridTargets,
  { fields }: Grid,
  index: number,
): WrittenColumn | Locked {
  const target = editability.columns[index]
  const field = fields[index]
  if (target === undefined || field === undefined) {
    return locked("The statement returned no columns")
  }
  if (target.kind === "locked") {
    return target
  }
  const { relation } = target
  const column = snapshot.relations
    .find(({ schema, name }) => schema === relation.schema && name === relation.name)
    ?.columns.find(({ name }) => name === target.column)
  if (column === undefined) {
    return locked("This column is not in the schema that was read: refresh the schema")
  }
  // The type of the field and not of the column: under a domain, it is the enum itself.
  const { typeOid } = field
  return {
    kind: "column",
    target,
    column,
    codec: types.codec(typeOid),
    labels: types.labels(typeOid),
  }
}

/**
 * Finds what a cell of the row under the cursor is written to, or why it cannot be edited. `index` is
 * that of its field. Returns null when the row is not loaded.
 */
export function cellTarget(
  targets: GridTargets,
  queue: ChangeQueue,
  grid: Grid,
  index: number,
): CellTarget | Locked | null {
  const { newRow } = grid
  const row = grid.rowAt(grid.row)
  if (newRow === null && row === undefined) {
    return null
  }
  const found = columnAt(targets, grid, index)
  if (found.kind === "locked") {
    return found
  }
  const { target, column, codec, labels } = found
  const { relation } = target
  if (newRow !== null || row === undefined) {
    const current = newRow?.overlay.get(index) ?? { kind: "default" }
    const added: NewRowRef = { kind: "new", id: newRow?.row.id ?? "" }
    return { kind: "cell", row: added, relation, column, codec, labels, original: null, current }
  }
  const key = keyOfRow(target.key, row)
  if (key === null) {
    return locked(`The query found no row of ${relation.name} here, so there is nothing to edit`)
  }
  const { compared } = target
  const stored: StoredRowRef =
    compared === undefined
      ? { kind: "stored", relation, key }
      : {
          kind: "stored",
          relation,
          key,
          original: compared.map((one) => ({ column: one.column, value: row[one.field] ?? null })),
        }
  const change = queue.find(stored)
  if (change?.kind === "delete") {
    return locked("This row is queued for deletion: undo that to edit it")
  }
  const original = row[index] ?? null
  // The value is compared when it is written, as are all those of a row that has no key.
  const lock = lockOfValues(
    targets.types,
    grid.fields,
    [
      { column: column.name, index },
      ...[...target.key, ...(compared ?? [])].map(
        (one): SourceColumn => ({ column: one.column, index: one.field }),
      ),
    ],
    row,
  )
  if (lock !== null) {
    return locked(lock)
  }
  const edit =
    change?.kind === "update" ? change.edits.find((one) => one.column === column.name) : undefined
  return {
    kind: "cell",
    row: stored,
    relation,
    column,
    codec,
    labels,
    original,
    current: edit?.to ?? { kind: "value", value: original },
  }
}
