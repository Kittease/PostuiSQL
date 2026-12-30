// How the queued changes look on the rows of a result, and how many there are in each table.
import type { Change, NewValue, RelationRef, Row } from "../../core/index.ts"
import type { ChangeQueue, NewRowRef, StoredRowRef } from "./model.ts"

/** Where a column of a relation is in the rows of a result. */
export interface SourceColumn {
  readonly column: string
  /** Its position in the row, from 0. */
  readonly index: number
}

/** A relation that a result reads its rows from. A join has several. */
export interface RowSource {
  readonly relation: RelationRef
  /** Every column of the primary key. */
  readonly key: readonly SourceColumn[]
  /** Every column of the result that comes from the relation, those of the key included. */
  readonly columns: readonly SourceColumn[]
}

/** What the queue does to a row. */
export type RowMark = "new" | "changed" | "deleted"

/** A row of a result as it will be once the queue is applied. */
export interface ProjectedRow {
  /** Null when no queued change is about the row. */
  readonly mark: RowMark | null
  /**
   * What to show instead of the values that were read, by position in the row. A new row has an
   * entry for each column of its relation.
   */
  readonly overlay: ReadonlyMap<number, NewValue>
}

/** A row that only exists in the queue. */
export interface ProjectedNewRow extends ProjectedRow {
  readonly row: NewRowRef
  readonly mark: "new"
}

/** The queued changes of one table. */
export interface TableSummary {
  readonly relation: RelationRef
  readonly inserts: number
  readonly updates: number
  readonly deletes: number
  /** In the order of the queue. */
  readonly changes: readonly Change[]
}

/**
 * The reference of the row of `source` that `row` was read from. Null when the key is NULL, as
 * when an outer join found no row.
 */
export function storedRow(source: RowSource, row: Row): StoredRowRef | null {
  const key = source.key.map(({ column, index }) => ({ column, value: row[index] ?? null }))
  if (key.length === 0 || key.some(({ value }) => value === null)) {
    return null
  }
  return { kind: "stored", relation: source.relation, key }
}

/**
 * Projects the queue onto a row as it was read. A joined row is deleted when one of its sources
 * is, else changed when one of them is. An edit of a column that the result does not hold marks
 * the row without an overlay.
 */
export function projectRow(
  queue: ChangeQueue,
  sources: readonly RowSource[],
  row: Row,
): ProjectedRow {
  const overlay = new Map<number, NewValue>()
  let mark: RowMark | null = null
  if (queue.changes.length === 0) {
    return { mark, overlay }
  }
  for (const source of sources) {
    const stored = storedRow(source, row)
    const change = stored === null ? undefined : queue.find(stored)
    if (change?.kind === "delete") {
      mark = "deleted"
    } else if (change?.kind === "update") {
      mark ??= "changed"
      for (const { column, index } of source.columns) {
        const edit = change.edits.find((one) => one.column === column)
        if (edit !== undefined) {
          overlay.set(index, edit.to)
        }
      }
    }
  }
  return { mark, overlay }
}

/**
 * The rows queued for insertion in the relation of `source`, in the order of the queue. They are
 * in no result yet: the caller decides where to show them.
 */
export function projectNewRows(queue: ChangeQueue, source: RowSource): ProjectedNewRow[] {
  const rows: ProjectedNewRow[] = []
  for (const change of queue.changes) {
    if (change.kind !== "insert" || !sameRelation(change.relation, source.relation)) {
      continue
    }
    const overlay = new Map<number, NewValue>()
    for (const { column, index } of source.columns) {
      const assignment = change.values.find((one) => one.column === column)
      overlay.set(index, assignment?.to ?? { kind: "default" })
    }
    rows.push({ row: { kind: "new", id: change.id }, mark: "new", overlay })
  }
  return rows
}

/** Groups the changes by table, in the order the tables first appear in the queue. */
export function summarizeByTable(changes: readonly Change[]): TableSummary[] {
  const tables = new Map<string, Change[]>()
  for (const change of changes) {
    const { schema, name } = change.relation
    const table = JSON.stringify([schema, name])
    const queued = tables.get(table)
    if (queued === undefined) {
      tables.set(table, [change])
    } else {
      queued.push(change)
    }
  }
  const summaries: TableSummary[] = []
  for (const queued of tables.values()) {
    const first = queued[0]
    if (first !== undefined) {
      const count = (kind: Change["kind"]) => queued.filter((one) => one.kind === kind).length
      summaries.push({
        relation: first.relation,
        inserts: count("insert"),
        updates: count("update"),
        deletes: count("delete"),
        changes: queued,
      })
    }
  }
  return summaries
}

function sameRelation(a: RelationRef, b: RelationRef): boolean {
  return a.schema === b.schema && a.name === b.name
}
