// Turns the change queue into the statements that write it, and into the text the user reviews.
import type { CatalogSnapshot, ForeignKey, RelationRef } from "../core/catalog.ts"
import type {
  CellEdit,
  Change,
  DeleteChange,
  InsertChange,
  NewValue,
  OriginalValue,
  UpdateChange,
} from "../core/change.ts"
import { RefusedError } from "../core/errors.ts"
import { quoteIdentifier, quoteLiteral } from "../core/quote.ts"
import type { Value } from "../core/result.ts"

/** The part of the catalog that tells the types of the columns and the order of the tables. */
export type ChangeCatalog = Pick<CatalogSnapshot, "relations" | "foreignKeys">

/** One statement of a change set. It must affect exactly one row. */
export interface ChangeStatement {
  readonly kind: Change["kind"]
  readonly relation: RelationRef
  /** The changes it writes, in the order of the queue: several when they are about one row. */
  readonly changeIds: readonly string[]
  /** What to send, with `$1`, `$2`... for the values. No semicolon at the end. */
  readonly sql: string
  readonly params: readonly Value[]
  /** The column each of `params` is written to or compared with. */
  readonly paramColumns: readonly string[]
  /** What to show: `sql` with each `$n` written as a literal. */
  readonly display: string
  /** The primary key of the row, or empty for an insert. */
  readonly key: readonly OriginalValue[]
  /** The values it expects in the other columns. No row matches when one of them changed. */
  readonly original: readonly OriginalValue[]
}

/** The statements that write a queue, in the order to run them. */
export interface ChangeSet {
  readonly statements: readonly ChangeStatement[]
  /** Sentences for the user, about an order that may not suit the foreign keys. */
  readonly warnings: readonly string[]
}

/**
 * Builds the statements that write the queued changes.
 *
 * Changes to one row become one statement, and deleting a row makes its edits useless. Statements
 * keep the order of the queue, except where a foreign key needs another one: parents are inserted
 * first and deleted last. An update without edits writes nothing and has no statement.
 *
 * Throws a `RefusedError` when a change does not say which row it is about.
 */
export function buildChangeSet(changes: readonly Change[], catalog: ChangeCatalog): ChangeSet {
  const types = columnTypes(catalog)
  const { rows, warnings } = sortRows(mergeRows(changes), catalog.foreignKeys)
  const statements = rows.map((row) => {
    const table = tableName(row.change.relation)
    return buildStatement(row, (column) => types.get(columnKey(table, column)) ?? 0)
  })
  return { statements, warnings }
}

/** A query, with the values of its parameters. */
export interface ComparisonQuery {
  readonly sql: string
  readonly params: readonly Value[]
}

/**
 * Builds the query that explains why a statement matched no row. It returns no row when the key is
 * gone. Otherwise its row has one boolean for each of `statement.original`, in the same order:
 * whether the column still has that value, compared as the statement does.
 */
export function buildComparison(
  { relation, key, original }: ChangeStatement,
  catalog: ChangeCatalog,
): ComparisonQuery {
  const types = columnTypes(catalog)
  const table = tableName(relation)
  const typeOf = (column: string) => types.get(columnKey(table, column)) ?? 0
  const { sql, params } = render([
    "SELECT ",
    ...separate(
      original.map((one) => sameValueParts(one, typeOf)),
      ", ",
    ),
    ` FROM ${table}`,
    ...whereParts(key, [], typeOf),
  ])
  return { sql, params }
}

/** The relation as SQL writes it, which also identifies it. */
function tableName({ schema, name }: RelationRef): string {
  return `${quoteIdentifier(schema)}.${quoteIdentifier(name)}`
}

function columnKey(table: string, column: string): string {
  return `${table}.${quoteIdentifier(column)}`
}

function columnTypes({ relations }: ChangeCatalog): Map<string, number> {
  const types = new Map<string, number>()
  for (const { schema, name, columns } of relations) {
    const table = tableName({ schema, name })
    for (const column of columns) {
      types.set(columnKey(table, column.name), column.typeOid)
    }
  }
  return types
}

// Merging

/** What to do to one row, and the changes that asked for it. */
interface RowChange {
  readonly change: Change
  readonly ids: readonly string[]
}

function mergeRows(changes: readonly Change[]): RowChange[] {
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
    const row = rowName(change)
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
function rowName({ relation, key }: UpdateChange | DeleteChange): string {
  if (key.length === 0) {
    throw new RefusedError(
      `A change to ${tableName(relation)} has no primary key, so its row cannot be found. Discard it.`,
    )
  }
  const values = key.map(({ column, value }) => JSON.stringify([column, value])).sort()
  return `${tableName(relation)} ${values.join()}`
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
    return { kind: "update", id, relation, key, edits: [...edits.values()] }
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
  return change.kind === "delete"
    ? change.original
    : change.edits.map(({ column, from }) => ({ column, value: from }))
}

// Writing

/** A value inside a statement: a parameter in what is sent, a literal in what is shown. */
interface Bound {
  readonly column: string
  readonly value: Value
  readonly typeOid: number
}

type Part = string | Bound

type TypeOf = (column: string) => number

function buildStatement({ change, ids }: RowChange, typeOf: TypeOf): ChangeStatement {
  const { kind, relation } = change
  const key = kind === "insert" ? [] : change.key
  const keyColumns = new Set(key.map(({ column }) => column))
  const original =
    kind === "insert" ? [] : originalOf(change).filter(({ column }) => !keyColumns.has(column))
  const parts =
    change.kind === "insert"
      ? insertParts(change, typeOf)
      : change.kind === "update"
        ? [
            `UPDATE ${tableName(relation)}\nSET `,
            ...separate(
              change.edits.map(({ column, to }) => [
                `${quoteIdentifier(column)} = `,
                assigned(column, to, typeOf),
              ]),
              ",\n    ",
            ),
            ...whereParts(key, original, typeOf),
            "\nRETURNING *",
          ]
        : [`DELETE FROM ${tableName(relation)}`, ...whereParts(key, original, typeOf)]
  return { kind, relation, changeIds: ids, ...render(parts), key, original }
}

function insertParts({ relation, values }: InsertChange, typeOf: TypeOf): Part[] {
  const head = `INSERT INTO ${tableName(relation)}`
  if (values.length === 0) {
    return [`${head} DEFAULT VALUES\nRETURNING *`]
  }
  const columns = values.map(({ column }) => quoteIdentifier(column)).join(", ")
  const assignments = values.map(({ column, to }) => [assigned(column, to, typeOf)])
  return [`${head} (${columns})\nVALUES (`, ...separate(assignments, ", "), ")\nRETURNING *"]
}

function assigned(column: string, to: NewValue, typeOf: TypeOf): Part {
  return to.kind === "default" ? "DEFAULT" : { column, value: to.value, typeOid: typeOf(column) }
}

function whereParts(
  key: readonly OriginalValue[],
  original: readonly OriginalValue[],
  typeOf: TypeOf,
): Part[] {
  const conditions = [
    // PostgreSQL does not use an index for IS NOT DISTINCT FROM, and a primary key is never null.
    ...key.map((one) =>
      one.value === null ? sameValueParts(one, typeOf) : compareParts(one, "=", typeOf),
    ),
    ...original.map((one) => sameValueParts(one, typeOf)),
  ]
  return ["\nWHERE ", ...separate(conditions, "\n  AND ")]
}

function sameValueParts(one: OriginalValue, typeOf: TypeOf): Part[] {
  return compareParts(one, "IS NOT DISTINCT FROM", typeOf)
}

function compareParts({ column, value }: OriginalValue, operator: string, typeOf: TypeOf): Part[] {
  const typeOid = typeOf(column)
  const cast = comparedAsText.has(typeOid) ? "::text" : ""
  return [`${quoteIdentifier(column)}${cast} ${operator} `, { column, value, typeOid }]
}

function separate(items: readonly Part[][], separator: string): Part[] {
  return items.flatMap((item, index) => (index === 0 ? item : [separator, ...item]))
}

/** Writes both forms from the same parts, so that what is shown is what runs. */
function render(parts: readonly Part[]): {
  sql: string
  params: Value[]
  paramColumns: string[]
  display: string
} {
  const params: Value[] = []
  const paramColumns: string[] = []
  let sql = ""
  let display = ""
  for (const part of parts) {
    if (typeof part === "string") {
      sql += part
      display += part
    } else {
      params.push(part.value)
      paramColumns.push(part.column)
      sql += `$${params.length}`
      display += literal(part)
    }
  }
  return { sql, params, paramColumns, display }
}

/**
 * Types compared by their text, because `=` does not exist for them, only compares a size (boxes),
 * or reads the value as a number (`regclass`). All but the last ones come with their arrays.
 */
const comparedAsText = new Set([
  ...[114, 199], // json
  ...[142, 143], // xml
  ...[4072, 4073], // jsonpath
  ...[600, 1017], // point
  ...[602, 1019], // path
  ...[603, 1020], // box
  ...[604, 1027], // polygon
  ...[718, 719], // circle
  ...[24, 2202, 2203, 2204, 2205, 2206, 3734, 3769, 4089, 4096, 4191], // regproc, regclass...
])

const booleanOid = 16
const integerOids = new Set([20, 21, 23])
const numericOid = 1700

/**
 * Writes a value so that the server reads it as it reads the parameter. A bare number is only used
 * where that holds: a bare 0.1 is not equal to a `real` 0.1, and a bare 1.5 is rounded by an
 * `integer` column that refuses the parameter. A quoted value takes the type of its column.
 */
function literal({ value, typeOid }: Bound): string {
  if (value === null) {
    return "NULL"
  }
  if (typeOid === booleanOid && (value === "t" || value === "f")) {
    return value === "t" ? "true" : "false"
  }
  const bare =
    (integerOids.has(typeOid) && /^-?\d+$/.test(value)) ||
    (typeOid === numericOid && /^-?\d+(\.\d+)?$/.test(value))
  return bare ? value : quoteLiteral(value)
}

// Ordering

/** Changes that foreign keys order alike: same table and same kind. */
interface Group {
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
      const tables = new Set([group, ...rivals].map(({ table }) => table))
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
      columns.map((column) => columnKey(tableName(from), column)),
    ),
  )
  const groups = new Map<string, Group>()
  for (const [position, { change }] of rows.entries()) {
    const { kind } = change
    const table = tableName(change.relation)
    const repoints =
      change.kind === "update" &&
      change.edits.some(({ column }) => references.has(columnKey(table, column)))
    const name = `${kind} ${repoints} ${table}`
    const group = groups.get(name)
    if (group === undefined) {
      groups.set(name, { table, kind, repoints, positions: [position], placed: 0 })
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
    const child = tableName(from)
    parents.set(child, [...(parents.get(child) ?? []), tableName(to)])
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
