// The changes that wait to be applied, with undo and redo. It knows nothing about drawing or about
// the database.
import type {
  Assignment,
  CellEdit,
  Change,
  DeleteChange,
  NewValue,
  OriginalValue,
  RelationRef,
  UpdateChange,
} from "../../core/index.ts"

/** Names a row the server holds, by its primary key as it was read, or by its number. */
export interface StoredRowRef {
  readonly kind: "stored"
  readonly relation: RelationRef
  /** Every column of the primary key, in any order, or the `Relation.rowNumber` of the row. */
  readonly key: readonly OriginalValue[]
  /** As `UpdateChange.original`, for an edit. It is not a part of the name. */
  readonly original?: readonly OriginalValue[]
}

/** Names a row that only exists in the queue, by the id of its insert. */
export interface NewRowRef {
  readonly kind: "new"
  readonly id: string
}

/** Names a row that can be edited or deleted. */
export type RowRef = StoredRowRef | NewRowRef

/** Replaces the changes `removed`, found at `index`, with `inserted`. */
interface Splice {
  readonly index: number
  readonly removed: readonly Change[]
  readonly inserted: readonly Change[]
}

/** What one undo reverses, in the order it was done. */
type Step = readonly Splice[]

/** Text that is the same for two references to the same row, and only then. */
function identify(row: RowRef): string {
  if (row.kind === "new") {
    return JSON.stringify([row.id])
  }
  const parts: (string | null)[] = [row.relation.schema, row.relation.name]
  for (const { column, value } of row.key.toSorted((a, b) => (a.column < b.column ? -1 : 1))) {
    parts.push(column, value)
  }
  return JSON.stringify(parts)
}

/** The row that `change` is about. */
function rowOf(change: Change): RowRef {
  return change.kind === "insert"
    ? { kind: "new", id: change.id }
    : { kind: "stored", relation: change.relation, key: change.key }
}

/** The change that sets some cells of a row. Its first original values are the ones that count. */
function updateOf(
  id: string,
  relation: RelationRef,
  key: readonly OriginalValue[],
  edits: readonly CellEdit[],
  original: readonly OriginalValue[] | undefined,
): UpdateChange {
  return original === undefined
    ? { kind: "update", id, relation, key, edits }
    : { kind: "update", id, relation, key, edits, original }
}

function sameValue(a: NewValue, b: NewValue): boolean {
  return a.kind === "value" && b.kind === "value" ? a.value === b.value : a.kind === b.kind
}

/** `items` with the one for the column of `item` replaced, or with `item` added at the end. */
function withColumn<T extends { readonly column: string }>(items: readonly T[], item: T): T[] {
  return items.some(({ column }) => column === item.column)
    ? items.map((one) => (one.column === item.column ? item : one))
    : [...items, item]
}

/**
 * The queue of changes, for every table, in the order they are to be applied.
 *
 * It holds at most one change per row: a new change to a row is merged with the queued one. Each
 * method that changes the queue is one undo step and returns whether it changed anything; when it
 * did not, undo and redo are left as they were.
 */
export class ChangeQueue {
  #changes: readonly Change[] = []
  /** The same changes, by the identity of their row. */
  #byRow = new Map<string, Change>()
  #undo: Step[] = []
  #redo: Step[] = []
  #lastId = 0
  #revision = 0
  #connectionId = 0

  /** The number of the connection that the changes are about, or 0 before the first one. */
  get connectionId(): number {
    return this.#connectionId
  }

  /** A number that is another one after every modification, to know when to read it again. */
  get revision(): number {
    return this.#revision
  }

  /** The queued changes, ready to be applied. Every modification makes a new array. */
  get changes(): readonly Change[] {
    return this.#changes
  }

  /** The change queued for `row`, if there is one. */
  find(row: RowRef): Change | undefined {
    return this.#byRow.get(identify(row))
  }

  /** Queues a new row and returns its reference. Columns left out take their default. */
  insert(relation: RelationRef, values: readonly Assignment[] = []): NewRowRef {
    const id = this.#nextId()
    const set = values.filter(({ to }) => to.kind !== "default")
    this.#do([this.#append({ kind: "insert", id, relation, values: set })])
    return { kind: "new", id }
  }

  /**
   * Sets one cell of `row`.
   *
   * A stored row keeps the first original value of the cell, whatever `edit.from` says later, and
   * setting the cell back to it removes the edit. For a new row the insert itself changes and
   * `edit.from` is not used. A row queued for deletion cannot be edited.
   */
  update(row: RowRef, edit: CellEdit): boolean {
    const queued = this.find(row)
    if (queued?.kind === "delete") {
      return false
    }
    if (queued?.kind === "insert") {
      const { column, to } = edit
      const current = queued.values.find((one) => one.column === column)
      if (sameValue(current?.to ?? { kind: "default" }, to)) {
        return false
      }
      const values =
        to.kind === "default"
          ? queued.values.filter((one) => one.column !== column)
          : withColumn(queued.values, { column, to })
      const { id, relation } = queued
      return this.#do([this.#replace(queued, { kind: "insert", id, relation, values })])
    }
    if (row.kind === "new") {
      return false
    }

    const edits = queued?.edits ?? []
    const current = edits.find(({ column }) => column === edit.column)
    const from = current === undefined ? edit.from : current.from
    if (sameValue(current?.to ?? { kind: "value", value: from }, edit.to)) {
      return false
    }
    const restored = sameValue({ kind: "value", value: from }, edit.to)
    const kept = restored
      ? edits.filter(({ column }) => column !== edit.column)
      : withColumn(edits, { column: edit.column, from, to: edit.to })
    if (queued === undefined) {
      const { relation, key, original } = row
      const added = updateOf(this.#nextId(), relation, key, kept, original)
      return this.#do([this.#append(added)])
    }
    const { id, relation, key, original } = queued
    const change = updateOf(id, relation, key, kept, original)
    return this.#do([this.#replace(queued, kept.length === 0 ? null : change)])
  }

  /**
   * Queues the deletion of `row`, or drops the insert of a new row.
   *
   * `original` holds the values of the row as they were read, without queued edits. The edits of
   * the row are dropped but their original values are kept, so a conflict is still noticed. The
   * deletion goes to the end of the queue: rows that refer to this one may have been dealt with
   * since it was edited.
   */
  delete(row: RowRef, original: readonly OriginalValue[] = []): boolean {
    const queued = this.find(row)
    if (row.kind === "new") {
      return this.drop(row.id)
    }
    if (queued?.kind === "delete") {
      return false
    }
    const { relation, key } = row
    let values = original
    if (queued?.kind === "update") {
      for (const { column, value } of queued.original ?? []) {
        values = withColumn(values, { column, value })
      }
      for (const { column, from } of queued.edits) {
        values = withColumn(values, { column, value: from })
      }
    }
    const change: DeleteChange = {
      kind: "delete",
      id: queued?.id ?? this.#nextId(),
      relation,
      key,
      original: values.filter(({ column }) => !key.some((one) => one.column === column)),
    }
    if (queued === undefined) {
      return this.#do([this.#append(change)])
    }
    const last = this.#changes.length - 1
    return this.#do([this.#replace(queued, null), { index: last, removed: [], inserted: [change] }])
  }

  /** Removes one change, whatever its kind: its row is as if it had never been touched. */
  drop(id: string): boolean {
    const change = this.#changes.find((one) => one.id === id)
    return change !== undefined && this.#do([this.#replace(change, null)])
  }

  /** Removes every change, as one step that can be undone. */
  discardAll(): boolean {
    if (this.#changes.length === 0) {
      return false
    }
    return this.#do([{ index: 0, removed: this.#changes, inserted: [] }])
  }

  /**
   * Empties the queue and forgets its history. For when the changes were applied or the connection
   * closed: undo must not bring back a change that was written already.
   */
  reset(): void {
    this.#revision++
    this.#changes = []
    this.#byRow = new Map()
    this.#undo = []
    this.#redo = []
  }

  /**
   * Starts an empty queue for another connection, whose number it takes. It is the only way to give
   * it a number, so that no change goes from one connection to another.
   */
  startFor(connectionId: number): void {
    this.reset()
    this.#connectionId = connectionId
  }

  /**
   * Removes the changes that were written when the others were not, and forgets the history as `reset`
   * does.
   */
  settle(written: ReadonlySet<string>): void {
    const left = this.#changes.filter(({ id }) => !written.has(id))
    this.reset()
    this.#changes = left
    this.#byRow = new Map(left.map((change) => [identify(rowOf(change)), change]))
  }

  /** Reverses the last step. Returns false when there is nothing to undo. */
  undo(): boolean {
    const step = this.#undo.pop()
    if (step === undefined) {
      return false
    }
    for (const { index, removed, inserted } of step.toReversed()) {
      this.#splice({ index, removed: inserted, inserted: removed })
    }
    this.#redo.push(step)
    return true
  }

  /** Does the last undone step again. Returns false when there is nothing to redo. */
  redo(): boolean {
    const step = this.#redo.pop()
    if (step === undefined) {
      return false
    }
    for (const splice of step) {
      this.#splice(splice)
    }
    this.#undo.push(step)
    return true
  }

  /** Ids are never used twice, even after `reset`. */
  #nextId(): string {
    this.#lastId++
    return `change-${this.#lastId}`
  }

  #append(change: Change): Splice {
    return { index: this.#changes.length, removed: [], inserted: [change] }
  }

  #replace(queued: Change, by: Change | null): Splice {
    const index = this.#changes.findIndex(({ id }) => id === queued.id)
    return { index, removed: [queued], inserted: by === null ? [] : [by] }
  }

  #do(step: Step): boolean {
    for (const splice of step) {
      this.#splice(splice)
    }
    this.#undo.push(step)
    this.#redo = []
    return true
  }

  #splice({ index, removed, inserted }: Splice): void {
    this.#revision++
    this.#changes = this.#changes
      .slice(0, index)
      .concat(inserted, this.#changes.slice(index + removed.length))
    for (const change of removed) {
      this.#byRow.delete(identify(rowOf(change)))
    }
    for (const change of inserted) {
      this.#byRow.set(identify(rowOf(change)), change)
    }
  }
}
