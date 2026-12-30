// Which cells of the grid can be edited, and what is known of each one: the table and the row its
// value is written to, its type, and what the queue already holds for it.
import type { CatalogSnapshot, Column, NewValue, Row, Value } from "../../core/index.ts"
import {
  analyzeEditability,
  type Editability,
  keyOfRow,
  type Locked,
} from "../../db/editability.ts"
import { type Codec, createTypeRegistry, type TypeRegistry } from "../../pg/types/index.ts"
import type { Grid } from "../grid/grid.ts"
import type { ChangeQueue, StoredRowRef } from "../queue/model.ts"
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
  readonly row: StoredRowRef
  /** The column of the table, which the query may have named otherwise. */
  readonly column: Column
  readonly codec: Codec
  /** The value that was read. */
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
    editability: analyzeEditability(fields, source.sql, snapshot),
    snapshot,
    types: createTypeRegistry(connection.types),
  }
}

function locked(reason: string): Locked {
  return { kind: "locked", reason }
}

/** Finds what a cell is written to, or why it cannot be edited. `index` is that of its field. */
export function cellTarget(
  { editability, snapshot, types }: GridTargets,
  queue: ChangeQueue,
  { fields }: Grid,
  row: Row,
  index: number,
): CellTarget | Locked {
  const target = editability.columns[index]
  const field = fields[index]
  if (target === undefined || field === undefined) {
    return locked("The statement returned no columns")
  }
  if (target.kind === "locked") {
    return target
  }
  const { relation } = target
  const key = keyOfRow(target.key, row)
  if (key === null) {
    return locked(`The query found no row of ${relation.name} here, so there is nothing to edit`)
  }
  const column = snapshot.relations
    .find(({ schema, name }) => schema === relation.schema && name === relation.name)
    ?.columns.find(({ name }) => name === target.column)
  if (column === undefined) {
    return locked("This column is not in the schema that was read: refresh the schema")
  }
  const stored: StoredRowRef = { kind: "stored", relation, key }
  const change = queue.find(stored)
  if (change?.kind === "delete") {
    return locked("This row is queued for deletion: undo that to edit it")
  }
  const original = row[index] ?? null
  const edit =
    change?.kind === "update" ? change.edits.find((one) => one.column === column.name) : undefined
  return {
    kind: "cell",
    row: stored,
    column,
    codec: types.codec(field.typeOid),
    original,
    current: edit?.to ?? { kind: "value", value: original },
  }
}
