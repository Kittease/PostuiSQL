// What every engine does with the change queue before it writes its SQL: one statement for each row,
// in an order that suits the foreign keys.
import type { ForeignKey, RelationRef } from "../core/catalog.ts"
import type {
  CellEdit,
  Change,
  ChangeCatalog,
  ChangeSet,
  ChangeStatement,
  DeleteChange,
  OriginalValue,
  UpdateChange,
} from "../core/change.ts"
import type { Dialect } from "../core/dialect.ts"
import { RefusedError } from "../core/errors.ts"
import type { RenderedSql } from "./change-parts.ts"
import { relationKey } from "./relations.ts"

/** Tells the type of a column of one table, or 0 when the catalog does not have it. */
export type TypeOf = (column: string) => number

/** What the changes to one row come to. */
export interface RowWrite {
  readonly change: Change
  /** The primary key of the row, or empty for an insert. */
  readonly key: readonly OriginalValue[]
  /** The values that the other columns must still have. */
  readonly original: readonly OriginalValue[]
}

/** Writes the statement of one row, in the SQL of an engine. */
export type WriteRow = (row: RowWrite, typeOf: TypeOf) => RenderedSql

/**
 * Builds the statements that write the queued changes.
 *
 * Changes to one row become one statement, and deleting a row makes its edits useless. Statements
 * keep the order of the queue, except where a foreign key needs another one: parents are inserted
 * first and deleted last. An update without edits writes nothing and has no statement.
 *
 * Throws a `RefusedError` when a change does not say which row it is about.
 *
 * @param dialect that of the server, for the names in the messages.
 * @param write writes one row in the SQL of the engine.
 */
export function buildChangeSet(
  changes: readonly Change[],
  catalog: ChangeCatalog,
  dialect: Dialect,
  write: WriteRow,
): ChangeSet {
  const typesOf = columnTypes(catalog)
  const { rows, warnings } = sortRows(mergeRows(changes, dialect), catalog.foreignKeys, dialect)
  const statements = rows.map((row) => buildStatement(row, typesOf(row.change.relation), write))
  return { statements, warnings }
}

function columnKey(table: string, column: string): string {
  return `${table}.${column}`
}

/** Gives the types of the columns of any table of the catalog. */
export function columnTypes({ relations }: ChangeCatalog): (relation: RelationRef) => TypeOf {
  const types = new Map<string, number>()
  for (const { schema, name, columns } of relations) {
    const table = relationKey({ schema, name })
    for (const column of columns) {
      types.set(columnKey(table, column.name), column.typeOid)
    }
  }
  return (relation) => {
    const table = relationKey(relation)
    return (column) => types.get(columnKey(table, column)) ?? 0
  }
}

function buildStatement(
  { change, ids }: RowChange,
  typeOf: TypeOf,
  write: WriteRow,
): ChangeStatement {
  const { kind, relation } = change
  const key = kind === "insert" ? [] : change.key
  const keyColumns = new Set(key.map(({ column }) => column))
  const original =
    kind === "insert" ? [] : originalOf(change).filter(({ column }) => !keyColumns.has(column))
  const { sql, params, paramColumns, display } = write({ change, key, original }, typeOf)
  return { kind, relation, changeIds: ids, sql, params, paramColumns, display, key, original }
}

// Merging

/** What to do to one row, and the changes that asked for it. */
interface RowChange {
  readonly change: Change
  readonly ids: readonly string[]
}

function mergeRows(changes: readonly Change[], dialect: Dialect): RowChange[] {
  const merged: RowChange[] = []
  const positions = new Map<string, number>()
  for (const change of changes) {
    if (change.kind === "insert") {
      merged.push({ change, ids: [change.id] })
      continue
    }
    if (change.kind === "update" && change.edits.length === 0) {
      continue
    }
    const row = rowName(change, dialect)
    const position = positions.get(row)
    const earlier = position === undefined ? undefined : merged[position]
    if (position === undefined || earlier === undefined || earlier.change.kind === "insert") {
      positions.set(row, merged.length)
      merged.push({ change, ids: [change.id] })
    } else {
      merged[position] = {
        change: mergeTwo(earlier.change, change),
        ids: [...earlier.ids, change.id],
      }
    }
  }
  return merged
}

/** Identifies a row by its table and its key, in whatever order the columns of the key are. */
function rowName({ relation, key }: UpdateChange | DeleteChange, dialect: Dialect): string {
  if (key.length === 0) {
    throw new RefusedError(
      `A change to ${dialect.relationName(relation)} has no primary key, so its row cannot be found. Discard it.`,
    )
  }
  const values = key.map(({ column, value }) => JSON.stringify([column, value])).sort()
  return `${relationKey(relation)} ${values.join()}`
}

function mergeTwo(
  earlier: UpdateChange | DeleteChange,
  later: UpdateChange | DeleteChange,
): UpdateChange | DeleteChange {
  const { id, relation, key } = earlier
  if (earlier.kind === "update" && later.kind === "update") {
    // The first original is the one the server has: later ones may come from the queue.
    const edits = new Map<string, CellEdit>()
    for (const edit of [...earlier.edits, ...later.edits]) {
      const { from } = edits.get(edit.column) ?? edit
      edits.set(edit.column, { column: edit.column, from, to: edit.to })
    }
    const { original } = earlier
    return original === undefined
      ? { kind: "update", id, relation, key, edits: [...edits.values()] }
      : { kind: "update", id, relation, key, edits: [...edits.values()], original }
  }
  const original = new Map<string, OriginalValue>()
  for (const one of [...originalOf(earlier), ...originalOf(later)]) {
    if (!original.has(one.column)) {
      original.set(one.column, one)
    }
  }
  return { kind: "delete", id, relation, key, original: [...original.values()] }
}

function originalOf(change: UpdateChange | DeleteChange): readonly OriginalValue[] {
  if (change.kind === "delete") {
    return change.original
  }
  const { edits, original = [] } = change
  return [
    ...edits.map(({ column, from }) => ({ column, value: from })),
    ...original.filter(({ column }) => !edits.some((edit) => edit.column === column)),
  ]
}

// Ordering

/** Changes that foreign keys order alike: same table and same kind. */
interface Group {
  readonly relation: RelationRef
  /** Its `relationKey`. */
  readonly table: string
  readonly kind: Change["kind"]
  /** True for updates that may point a row to another parent. */
  readonly repoints: boolean
  /** Where its changes are in the queue, in order. */
  readonly positions: number[]
  /** How many of them are already placed. */
  placed: number
}

function sortRows(
  rows: readonly RowChange[],
  foreignKeys: readonly ForeignKey[],
  dialect: Dialect,
): { rows: readonly RowChange[]; warnings: readonly string[] } {
  const groups = groupRows(rows, foreignKeys)
  const ancestors = ancestorsOf(new Set(groups.map(({ table }) => table)), foreignKeys)
  const refersTo = (child: Group, parent: Group) =>
    ancestors.get(child.table)?.has(parent.table) === true

  /** Whether a foreign key wants `first` to run before `second`. */
  const precedes = (first: Group, second: Group) =>
    (first.kind === "insert" &&
      (second.kind === "insert" || second.repoints) &&
      refersTo(second, first)) ||
    (second.kind === "delete" && first.kind !== "insert" && refersTo(first, second))

  // Between tables that refer to each other, both orders are wanted: the queue decides.
  const before = groups.map((group) =>
    groups.filter((other) => precedes(other, group) && !precedes(group, other)),
  )

  const sorted: RowChange[] = []
  while (sorted.length < rows.length) {
    let next: Group | undefined
    let nextPosition = Number.POSITIVE_INFINITY
    for (const [index, group] of groups.entries()) {
      const position = group.positions[group.placed]
      if (
        position !== undefined &&
        position < nextPosition &&
        before[index]?.every((other) => other.placed === other.positions.length)
      ) {
        next = group
        nextPosition = position
      }
    }
    const row = rows[nextPosition]
    if (next === undefined || row === undefined) {
      // Not reached: `before` goes from inserts to updates to deletes, and along the foreign keys.
      throw new Error("The changes could not be put in order.")
    }
    next.placed++
    sorted.push(row)
  }

  const cycles = new Set<string>()
  for (const [index, group] of groups.entries()) {
    const rivals = groups.filter(
      (other, at) =>
        precedes(group, other) &&
        precedes(other, group) &&
        (at !== index || group.positions.length > 1),
    )
    if (rivals.length > 0) {
      const tables = new Set(
        [group, ...rivals].map(({ relation }) => dialect.relationName(relation)),
      )
      cycles.add([...tables].sort().join(", "))
    }
  }
  return { rows: sorted, warnings: [...cycles].map(cycleWarning) }
}

function cycleWarning(tables: string): string {
  return (
    `Foreign keys form a cycle (${tables}), so these changes run in the order they were queued. ` +
    "If the server refuses them, apply them in several steps."
  )
}

function groupRows(rows: readonly RowChange[], foreignKeys: readonly ForeignKey[]): Group[] {
  const references = new Set(
    foreignKeys.flatMap(({ from, columns }) =>
      columns.map((column) => columnKey(relationKey(from), column)),
    ),
  )
  const groups = new Map<string, Group>()
  for (const [position, { change }] of rows.entries()) {
    const { kind, relation } = change
    const table = relationKey(relation)
    const repoints =
      change.kind === "update" &&
      change.edits.some(({ column }) => references.has(columnKey(table, column)))
    const name = `${kind} ${repoints} ${table}`
    const group = groups.get(name)
    if (group === undefined) {
      groups.set(name, { relation, table, kind, repoints, positions: [position], placed: 0 })
    } else {
      group.positions.push(position)
    }
  }
  return [...groups.values()]
}

/** The tables each table refers to, directly or through others. Itself too when in a cycle. */
function ancestorsOf(
  tables: ReadonlySet<string>,
  foreignKeys: readonly ForeignKey[],
): Map<string, Set<string>> {
  const parents = new Map<string, string[]>()
  for (const { from, to } of foreignKeys) {
    const child = relationKey(from)
    parents.set(child, [...(parents.get(child) ?? []), relationKey(to)])
  }
  const ancestors = new Map<string, Set<string>>()
  for (const table of tables) {
    const found = new Set<string>()
    const waiting = [...(parents.get(table) ?? [])]
    for (let next = waiting.pop(); next !== undefined; next = waiting.pop()) {
      if (!found.has(next)) {
        found.add(next)
        waiting.push(...(parents.get(next) ?? []))
      }
    }
    ancestors.set(table, found)
  }
  return ancestors
}
