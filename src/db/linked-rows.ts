// Follows the foreign keys of a row of a result, in both directions: which tables they lead to, the
// statement that reads the rows there, and how many there are.
import type {
  CatalogSnapshot,
  Connection,
  Dialect,
  Field,
  ForeignKey,
  Relation,
  RelationRef,
  Value,
} from "../core/index.ts"
import { ConnectionError } from "../core/index.ts"
import { Names } from "../sql/completion-scope.ts"
import { relationsRead } from "../sql/relations-read.ts"
import { addCondition, type Condition } from "../sql/rewrite.ts"
import { foreignKeysOf } from "./catalog.ts"

/** A column to compare, and where the value it must have is. */
export interface LinkedColumn {
  /** The column of the table that the link leads to. */
  readonly column: string
  /** The column of the row that has the value. */
  readonly from: string
  /** The index of its field in the result. */
  readonly field: number
  /** The type of that field. */
  readonly typeOid: number
}

/** A foreign key seen from a row of a result, which holds it or is what it points to. */
export interface Link {
  /** The table it leads to. */
  readonly relation: RelationRef
  /** The columns that hold the foreign key, whichever table they are in. */
  readonly columns: readonly string[]
  /** Every column to compare, in the order of the foreign key. Empty when `problem` is set. */
  readonly pairs: readonly LinkedColumn[]
  /** Why it cannot be followed from this result, as a sentence, or null. */
  readonly problem: string | null
}

/** The rows of a statement, as far as links need to know them. */
export interface ResultShape {
  readonly fields: readonly Field[]
  /** The statement that gave them. */
  readonly sql: string
  readonly catalog: CatalogSnapshot
}

/** The table that a field comes from, or null for a computed one. */
function relationOf({ tableOid }: Field, { relations }: CatalogSnapshot): Relation | null {
  return tableOid === 0 ? null : (relations.find(({ oid }) => oid === tableOid) ?? null)
}

/** The name in its table of the column that a field comes from, or null. */
function columnOf(field: Field, relation: Relation): string | null {
  return field.tableOid === relation.oid
    ? (relation.columns.find(({ number }) => number === field.columnNumber)?.name ?? null)
    : null
}

/** Whether a statement reads a table more than once, as when it is joined to itself. */
function isReadTwice({ sql, catalog }: ResultShape, { oid }: Relation, dialect: Dialect): boolean {
  const names = new Names(catalog, dialect)
  return relationsRead(sql, dialect).filter((path) => names.find(path)?.oid === oid).length > 1
}

/**
 * Finds the values that a link needs in the rows. `at` is the field under the cursor: it is the one
 * that counts for its own column. The server does not say through which alias a column was read, so
 * another column of a table that is joined to itself could be the one of another row.
 */
function linkTo(
  shape: ResultShape,
  relation: Relation,
  at: number,
  target: RelationRef,
  { columns }: ForeignKey,
  compared: readonly string[],
  held: readonly string[],
  dialect: Dialect,
): Link {
  const { fields } = shape
  const pairs: LinkedColumn[] = []
  let problem: string | null = null
  for (const [index, from] of held.entries()) {
    const isHere = (field: Field | undefined) =>
      field !== undefined && columnOf(field, relation) === from
    const field = isHere(fields[at]) ? at : fields.findIndex(isHere)
    const typeOid = fields[field]?.typeOid
    const column = compared[index]
    if (typeOid === undefined || column === undefined) {
      problem ??= `${relation.name}.${from} is not in these rows. Add it to the statement, then try again.`
    } else if (field !== at && isReadTwice(shape, relation, dialect)) {
      problem ??=
        held.length === 1
          ? `The statement reads ${relation.name} more than once. Go to its column ${from}, then try again.`
          : `The statement reads ${relation.name} more than once, so the row to follow is not known.`
    } else {
      pairs.push({ column, from, field, typeOid })
    }
  }
  return {
    relation: { schema: target.schema, name: target.name },
    columns,
    pairs: problem === null ? pairs : [],
    problem,
  }
}

/** The foreign keys that the column of a field is part of. Those of this column alone come first. */
export function linksFrom(shape: ResultShape, at: number, dialect: Dialect): readonly Link[] {
  const { fields, catalog } = shape
  const field = fields[at]
  const relation = field === undefined ? null : relationOf(field, catalog)
  const column = field === undefined || relation === null ? null : columnOf(field, relation)
  if (relation === null || column === null) {
    return []
  }
  const { schema, name } = relation
  const { outgoing } = foreignKeysOf(catalog, { schema, name })
  const own = outgoing.filter(({ columns }) => columns.includes(column))
  return [
    ...own.filter(({ columns }) => columns.length === 1),
    ...own.filter(({ columns }) => columns.length > 1),
  ].map((key) =>
    linkTo(shape, relation, at, key.to, key, key.referencedColumns, key.columns, dialect),
  )
}

/** A table whose rows others can reference. */
export interface ReferencedTable {
  readonly relation: RelationRef
  /** The foreign keys that point to it, in the order of the catalog. */
  readonly links: readonly Link[]
}

/**
 * The foreign keys that point to the row under the cursor. In a join, it is the row of the table that
 * the field comes from. Null when the field comes from no table and the rows from several.
 */
export function linksTo(shape: ResultShape, at: number, dialect: Dialect): ReferencedTable | null {
  const { fields, catalog } = shape
  const field = fields[at]
  let relation = field === undefined ? null : relationOf(field, catalog)
  if (relation === null) {
    const oids = new Set(fields.map(({ tableOid }) => tableOid).filter((oid) => oid !== 0))
    const [only] = oids
    relation = oids.size === 1 ? (catalog.relations.find(({ oid }) => oid === only) ?? null) : null
  }
  if (relation === null) {
    return null
  }
  const { schema, name } = relation
  const table = relation
  const { incoming } = foreignKeysOf(catalog, { schema, name })
  return {
    relation: { schema, name },
    links: incoming.map((key) =>
      linkTo(shape, table, at, key.from, key, key.columns, key.referencedColumns, dialect),
    ),
  }
}

/** How SQL names the number of the rows of a table without a primary key, or null. */
export function rowNumberIn(catalog: CatalogSnapshot | null, table: RelationRef): string | null {
  const relation = catalog?.relations.find(
    ({ schema, name }) => schema === table.schema && name === table.name,
  )
  return relation?.rowNumber?.name ?? null
}

/**
 * The statement that reads every row of a table, without a final semicolon.
 *
 * @param rowNumber that of `rowNumberIn`: without it in the result, no row can be changed.
 */
export function wholeTableSql(
  relation: RelationRef,
  dialect: Dialect,
  rowNumber: string | null = null,
): string {
  const number = rowNumber === null ? "" : `${dialect.quoteIdentifier(rowNumber)}, `
  return `SELECT ${number}* FROM ${dialect.relationName(relation)}`
}

/**
 * The statement that reads the rows a link leads to, without a final semicolon.
 *
 * @param values those of `link.pairs`, in the same order. None is NULL: a foreign key with a NULL
 * points to nothing.
 * @param rowNumber as for `wholeTableSql`.
 */
export function linkedRowsSql(
  { relation, pairs }: Link,
  values: readonly Value[],
  dialect: Dialect,
  rowNumber: string | null = null,
): string {
  let sql = wholeTableSql(relation, dialect, rowNumber)
  for (const [index, { column, typeOid }] of pairs.entries()) {
    // The type is that of the value: `5.00` is a number for an integer column, but not as a text.
    const value = values[index] ?? null
    const condition: Condition = { kind: "column", column, operator: "=", values: [value], typeOid }
    sql = addCondition(sql, condition, dialect)
  }
  return sql
}

/** How to count rows. */
export interface CountRowsOptions {
  /** Aborting it cancels the request, which then rejects. */
  readonly signal: AbortSignal
  /** The longest the server may take. */
  readonly timeoutMs: number
}

/**
 * Counts the rows of a query, or gives null when the server refuses or takes too long. The request
 * has a read-only transaction of its own: only call it while the user has none open.
 */
export async function countRowsOf(
  connection: Connection,
  sql: string,
  { signal, timeoutMs }: CountRowsOptions,
): Promise<number | null> {
  try {
    const { rows } = await connection.transaction(
      (transaction) =>
        transaction.execute(`SELECT count(*) FROM (${sql}) AS r`, [], { signal, timeoutMs }),
      { signal, readOnly: true },
    )
    const count = rows[0]?.[0] ?? null
    return count === null ? null : Number(count)
  } catch (error) {
    if (signal.aborted || error instanceof ConnectionError) {
      throw error
    }
    return null
  }
}
