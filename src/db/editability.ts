// Decides which cells of a result can be edited, and says why the others cannot.
import {
  type CatalogSnapshot,
  type Column,
  type Relation,
  type RelationRef,
  relationRef,
} from "../core/catalog.ts"
import type { OriginalValue } from "../core/change.ts"
import type { Dialect } from "../core/dialect.ts"
import type { Engine } from "../core/engine.ts"
import type { Field, Row } from "../core/result.ts"
import { Names } from "../sql/completion-scope.ts"
import { relationsRead } from "../sql/relations-read.ts"

/** Where a result has a column of a primary key. */
export interface KeyField {
  readonly column: string
  /** The index of its field in the result. */
  readonly field: number
}

/** Something that cannot be changed. */
export interface Locked {
  readonly kind: "locked"
  /** What to tell the user, such as `customers.id is not in the result`. No final period. */
  readonly reason: string
}

/** A column of a result whose values can be written back to a table. */
export interface EditTarget {
  readonly kind: "editable"
  readonly relation: RelationRef
  /** Its name in the table, which the query may have changed. */
  readonly column: string
  /** Every column of the primary key of the table. */
  readonly key: readonly KeyField[]
}

/** The table where rows can be added, and from which those of the result can be deleted. */
export interface RowTarget {
  readonly kind: "editable"
  readonly relation: RelationRef
  /** Every column of the primary key of the table. */
  readonly key: readonly KeyField[]
}

/** What can be changed in a result, apart from what a read-only profile forbids. */
export interface Editability {
  /** One for each field of the result, in the same order. */
  readonly columns: readonly (EditTarget | Locked)[]
  /** Whether rows can be inserted and deleted. Both need all the columns to be of one table. */
  readonly rows: RowTarget | Locked
}

/** What the columns that come from one table have in common. */
interface Source {
  /** Null when the catalog does not have it. */
  readonly relation: Relation | null
  readonly key: readonly KeyField[]
  /** Why none of its rows can be changed, or null when they can. */
  readonly lock: string | null
}

/**
 * Finds where each value of a result can be written.
 *
 * A column is editable when it is a plain column of a table whose whole primary key is in the
 * result. The server tells which table a column is from but not through which alias, so a table
 * that `sql` joins to itself is locked: the key could be the one of another row.
 *
 * @param sql the statement that gave the result, which has to be a single one.
 * @param engine that of the connection the result came from.
 */
export function analyzeEditability(
  fields: readonly Field[],
  sql: string,
  catalog: CatalogSnapshot,
  engine: Engine,
): Editability {
  const names = new Names(catalog, engine.dialect)
  const reads = new Map<number, number>()
  for (const path of relationsRead(sql, engine.dialect)) {
    const oid = names.find(path)?.oid
    if (oid !== undefined) {
      reads.set(oid, (reads.get(oid) ?? 0) + 1)
    }
  }
  const shown = new ShownNames(names, engine.dialect)
  const systemSchemas = new Set(
    catalog.schemas.filter(({ system }) => system).map(({ name }) => name),
  )

  const sources = new Map<number, Source>()
  for (const { tableOid } of fields) {
    if (tableOid !== 0 && !sources.has(tableOid)) {
      const relation = catalog.relations.find(({ oid }) => oid === tableOid) ?? null
      const key = relation === null ? [] : keyFields(relation, fields)
      const lock =
        relation === null
          ? notInCatalog
          : lockOf(relation, key, shown, {
              owner: systemSchemas.has(relation.schema) ? engine.name : null,
              repeated: (reads.get(tableOid) ?? 0) > 1,
            })
      sources.set(tableOid, { relation, key, lock })
    }
  }
  return {
    columns: fields.map((field) => columnTarget(field, sources.get(field.tableOid), shown)),
    rows: rowTarget(fields, [...sources.values()], shown),
  }
}

/**
 * Where the primary key is in the rows of a result, when it names each of them: a join can give the
 * same row of a table more than once.
 */
export function rowKeyOf(
  fields: readonly Field[],
  sql: string,
  catalog: CatalogSnapshot,
  engine: Engine,
): number[] {
  const { rows } = analyzeEditability(fields, sql, catalog, engine)
  return rows.kind === "editable" && relationsRead(sql, engine.dialect).length === 1
    ? rows.key.map(({ field }) => field)
    : []
}

/**
 * Reads the primary key of a row, to put it in a change. Returns null when the row has none: an
 * outer join found nothing in that table, so there is nothing to edit or to delete.
 */
export function keyOfRow(key: readonly KeyField[], row: Row): OriginalValue[] | null {
  const values = key.map(({ column, field }) => ({ column, value: row[field] ?? null }))
  return values.some(({ value }) => value === null) ? null : values
}

/** Names as the user can write them. */
class ShownNames {
  private readonly names: Names
  private readonly dialect: Dialect

  constructor(names: Names, dialect: Dialect) {
    this.names = names
    this.dialect = dialect
  }

  /** The name of a table, without its schema when it is not needed. */
  table(relation: Relation): string {
    return this.names.isVisible(relation)
      ? this.dialect.quoteIdentifier(relation.name)
      : this.dialect.relationName({ schema: relation.schema, name: relation.name })
  }

  column(relation: Relation, name: string): string {
    return `${this.table(relation)}.${this.dialect.quoteIdentifier(name)}`
  }
}

const notInCatalog = "Its table is not in the schema that was read: refresh the schema"

/** Finds the columns of the primary key that are in the result. */
function keyFields(relation: Relation, fields: readonly Field[]): KeyField[] {
  const found: KeyField[] = []
  for (const column of relation.primaryKey?.columns ?? []) {
    const number = relation.columns.find(({ name }) => name === column)?.number
    const field = fields.findIndex(
      ({ tableOid, columnNumber }) => tableOid === relation.oid && columnNumber === number,
    )
    if (field !== -1) {
      found.push({ column, field })
    }
  }
  return found
}

/**
 * Says why the rows of a relation cannot be changed, or returns null when they can.
 *
 * @param owner the name of the engine when the relation is one of its own, or null.
 */
function lockOf(
  relation: Relation,
  key: readonly KeyField[],
  names: ShownNames,
  { owner, repeated }: { readonly owner: string | null; readonly repeated: boolean },
): string | null {
  const table = names.table(relation)
  if (relation.kind === "view") {
    return `${table} is a view`
  }
  if (relation.kind === "materialized-view") {
    return `${table} is a materialized view`
  }
  if (owner !== null) {
    return `${table} belongs to ${owner} itself`
  }
  if (relation.primaryKey === null) {
    return `${table} has no primary key`
  }
  if (repeated) {
    return `${table} is in the query more than once, so the row to change is uncertain`
  }
  const missing = relation.primaryKey.columns
    .filter((name) => !key.some(({ column }) => column === name))
    .map((name) => names.column(relation, name))
  if (missing.length > 0) {
    return `${listed(missing)} ${missing.length === 1 ? "is" : "are"} not in the result`
  }
  return null
}

function columnTarget(
  field: Field,
  source: Source | undefined,
  names: ShownNames,
): EditTarget | Locked {
  if (source === undefined) {
    return locked("The query computes this value: it is not a column of a table")
  }
  const { relation, key, lock } = source
  if (relation === null) {
    return locked(notInCatalog)
  }
  if (field.columnNumber < 0) {
    return locked(`This is a system column of ${names.table(relation)}`)
  }
  const column = relation.columns.find(({ number }) => number === field.columnNumber)
  if (column === undefined) {
    return locked("This column is not in the schema that was read: refresh the schema")
  }
  const reason = columnLock(relation, column, names) ?? lock
  return reason === null
    ? { kind: "editable", relation: relationRef(relation), column: column.name, key }
    : locked(reason)
}

/** Says why the server refuses any value of ours in a column, or returns null. */
function columnLock(relation: Relation, column: Column, names: ShownNames): string | null {
  const name = names.column(relation, column.name)
  if (column.generated) {
    return `${name} is generated from other columns`
  }
  return column.identity === "always" ? `${name} is always numbered by the server` : null
}

function rowTarget(
  fields: readonly Field[],
  sources: readonly Source[],
  names: ShownNames,
): RowTarget | Locked {
  const [source, ...others] = sources
  if (fields.length === 0) {
    return locked("The statement returned no columns")
  }
  if (source === undefined) {
    return locked("No column of the result comes from a table")
  }
  if (others.length > 0) {
    const tables = sources.map(({ relation }) =>
      relation === null ? "an unknown table" : names.table(relation),
    )
    return locked(`The rows come from several tables: ${listed(tables)}`)
  }
  const { relation, key, lock } = source
  return relation === null || lock !== null
    ? locked(lock ?? notInCatalog)
    : { kind: "editable", relation: relationRef(relation), key }
}

function locked(reason: string): Locked {
  return { kind: "locked", reason }
}

function listed(items: readonly string[]): string {
  const last = items.at(-1) ?? ""
  return items.length > 1 ? `${items.slice(0, -1).join(", ")} and ${last}` : last
}
