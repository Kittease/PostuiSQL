// The SQL of the change queue for SQLite. What the queue comes to is in `src/db/changeset.ts`.
import type { RelationRef } from "../../core/catalog.ts"
import type {
  Change,
  ChangeCatalog,
  ChangeSet,
  ChangeStatement,
  ComparisonQuery,
  InsertChange,
  OriginalValue,
  UpdateChange,
} from "../../core/change.ts"
import { RefusedError } from "../../core/errors.ts"
import { type Part, render, separate } from "../../db/change-parts.ts"
import * as shared from "../../db/changeset.ts"
import type { ListedStatement } from "./database-file.ts"
import { sqliteDialect } from "./dialect.ts"
import { literal } from "./literal.ts"
import { classOf, typeNumbers } from "./values.ts"

const { quoteIdentifier, relationName, defaultRow } = sqliteDialect

/** `Engine.buildChanges` of SQLite. */
export function buildChangeSet(changes: readonly Change[], catalog: ChangeCatalog): ChangeSet {
  return shared.buildChangeSet(
    changes,
    catalog,
    sqliteDialect,
    ({ change, key, original }, typeOf) =>
      render(partsOf(change, key, original, typeOf, catalog), sqliteDialect),
  )
}

/** The statements of a change set as the process of the file takes them. Each writes one row. */
export function listedStatements(
  statements: readonly ChangeStatement[],
  catalog: ChangeCatalog,
): readonly ListedStatement[] {
  const typesOf = shared.columnTypes(catalog)
  return statements.map(({ sql, params, paramColumns, relation }): ListedStatement => {
    const typeOf = typesOf(relation)
    return { sql, params, paramTypes: paramColumns.map(typeOf), expectedRows: 1 }
  })
}

/** What `buildComparison` writes, with the types of its parameters. */
export function listedComparison(
  { relation, key, original }: ChangeStatement,
  catalog: ChangeCatalog,
): ListedStatement {
  const typeOf = shared.columnTypes(catalog)(relation)
  const comparisons = original.map((one): Part[] => [
    "iif(",
    ...sameValueParts(one, typeOf),
    ", 't', 'f')",
  ])
  const { sql, params, paramColumns } = render(
    [
      "SELECT ",
      // SQLite refuses a query without a column.
      ...(comparisons.length === 0 ? ["1"] : separate(comparisons, ", ")),
      ` FROM ${relationName(relation)}`,
      ...whereParts(relation, key, [], typeOf),
    ],
    sqliteDialect,
  )
  return { sql, params, paramTypes: paramColumns.map(typeOf), expectedRows: null }
}

/** `Engine.buildComparison` of SQLite. */
export function buildComparison(
  statement: ChangeStatement,
  catalog: ChangeCatalog,
): ComparisonQuery {
  const { sql, params } = listedComparison(statement, catalog)
  return { sql, params }
}

function partsOf(
  change: Change,
  key: readonly OriginalValue[],
  original: readonly OriginalValue[],
  typeOf: shared.TypeOf,
  catalog: ChangeCatalog,
): Part[] {
  const { relation } = change
  const table = relationName(relation)
  switch (change.kind) {
    case "insert":
      return insertParts(table, change, typeOf)
    case "update":
      return [
        `UPDATE ${table}\nSET `,
        ...separate(assignmentParts(change, typeOf, catalog), ",\n    "),
        ...whereParts(relation, key, original, typeOf),
        "\nRETURNING *",
      ]
    case "delete":
      return [`DELETE FROM ${table}`, ...whereParts(relation, key, original, typeOf)]
  }
}

/** SQLite has no word for the default of one column: it takes it when the column is left out. */
function insertParts(table: string, { values }: InsertChange, typeOf: shared.TypeOf): Part[] {
  const columns: string[] = []
  const written: Part[][] = []
  for (const { column, to } of values) {
    if (to.kind === "value") {
      columns.push(quoteIdentifier(column))
      written.push([{ column, value: to.value, typeOid: typeOf(column) }])
    }
  }
  return columns.length === 0
    ? [`INSERT INTO ${table} ${defaultRow}\nRETURNING *`]
    : [
        `INSERT INTO ${table} (${columns.join(", ")})\nVALUES (`,
        ...separate(written, ", "),
        ")\nRETURNING *",
      ]
}

function assignmentParts(
  { relation, edits }: UpdateChange,
  typeOf: shared.TypeOf,
  catalog: ChangeCatalog,
): Part[][] {
  return edits.map(({ column, to }): Part[] => [
    `${quoteIdentifier(column)} = `,
    to.kind === "default"
      ? defaultOf(relation, column, catalog)
      : { column, value: to.value, typeOid: typeOf(column) },
  ])
}

/** The default of a column as an expression, since `UPDATE` has no `DEFAULT` in SQLite. */
function defaultOf(
  { schema, name }: RelationRef,
  column: string,
  { relations }: ChangeCatalog,
): string {
  const text = relations
    .find((one) => one.schema === schema && one.name === name)
    ?.columns.find((one) => one.name === column)?.defaultValue
  return text === undefined || text === null ? "NULL" : defaultExpression(text)
}

/** Writes what follows `DEFAULT` in a table so that it means the same in an `UPDATE`. */
function defaultExpression(text: string): string {
  const quoted = /^(?:"((?:[^"]|"")*)"|`((?:[^`]|``)*)`|\[([^\]]*)\])$/.exec(text)
  if (quoted !== null) {
    const [, double, back, bracketed] = quoted
    return literal(
      double?.replaceAll('""', '"') ?? back?.replaceAll("``", "`") ?? bracketed ?? "",
      typeNumbers.text,
    )
  }
  if (/^(?:null|true|false|current_date|current_time|current_timestamp)$/i.test(text)) {
    return text
  }
  // `DEFAULT open` is the text `open`. In an UPDATE, it would be a column.
  return /^[\p{L}_\u0080-\uffff][\w$\u0080-\uffff]*$/u.test(text)
    ? literal(text, typeNumbers.text)
    : `(${text})`
}

function whereParts(
  relation: RelationRef,
  key: readonly OriginalValue[],
  original: readonly OriginalValue[],
  typeOf: shared.TypeOf,
): Part[] {
  if (key.some(({ value }) => value === null)) {
    // Unlike other engines, SQLite takes several rows with NULL in their primary key.
    throw new RefusedError(
      `A change to ${relationName(relation)} is for a row with NULL in its primary key. Other rows can have the same, so its row cannot be told. Discard it.`,
    )
  }
  const conditions = [
    ...key.map((one) => compareParts(one, "=", typeOf)),
    ...original.map((one) => sameValueParts(one, typeOf)),
  ]
  return ["\nWHERE ", ...separate(conditions, "\n  AND ")]
}

function sameValueParts(one: OriginalValue, typeOf: shared.TypeOf): Part[] {
  return compareParts(one, "IS", typeOf)
}

/**
 * A column can ignore the case of its texts, or the spaces at their end (`COLLATE NOCASE`, `RTRIM`).
 * Texts are compared exactly all the same: otherwise a row that changed would pass for the same one.
 */
function compareParts(
  { column, value }: OriginalValue,
  operator: string,
  typeOf: shared.TypeOf,
): Part[] {
  const typeOid = typeOf(column)
  const isText = value !== null && classOf(value, typeOid) === "text"
  return [
    `${quoteIdentifier(column)} ${operator} `,
    { column, value, typeOid },
    ...(isText ? [" COLLATE BINARY"] : []),
  ]
}
