// The SQL of the change queue for PostgreSQL. What the queue comes to is in `src/db/changeset.ts`.
import type {
  Change,
  ChangeCatalog,
  ChangeSet,
  ChangeStatement,
  ComparisonQuery,
  InsertChange,
  NewValue,
  OriginalValue,
} from "../../core/index.ts"
import { type Part, type RenderedSql, render, separate } from "../../db/change-parts.ts"
import * as shared from "../../db/changeset.ts"
import { postgresqlDialect } from "./dialect.ts"

export type { ChangeCatalog, ChangeStatement }

const { quoteIdentifier, relationName, defaultRow } = postgresqlDialect

/** `Engine.buildChanges` of PostgreSQL. */
export function buildChangeSet(changes: readonly Change[], catalog: ChangeCatalog): ChangeSet {
  return shared.buildChangeSet(changes, catalog, postgresqlDialect, writeRow)
}

/** `Engine.buildComparison` of PostgreSQL. */
export function buildComparison(
  { relation, key, original }: ChangeStatement,
  catalog: ChangeCatalog,
): ComparisonQuery {
  const typeOf = shared.columnTypes(catalog)(relation)
  const comparisons = original.map((one) => sameValueParts(one, typeOf))
  const { sql, params } = render(
    [
      "SELECT ",
      ...separate(comparisons, ", "),
      ` FROM ${relationName(relation)}`,
      ...whereParts(key, [], typeOf),
    ],
    postgresqlDialect,
  )
  return { sql, params }
}

function writeRow({ change, key, original }: shared.RowWrite, typeOf: shared.TypeOf): RenderedSql {
  return render(partsOf(change, key, original, typeOf), postgresqlDialect)
}

function partsOf(
  change: Change,
  key: readonly OriginalValue[],
  original: readonly OriginalValue[],
  typeOf: shared.TypeOf,
): Part[] {
  const table = relationName(change.relation)
  switch (change.kind) {
    case "insert":
      return insertParts(table, change, typeOf)
    case "update": {
      const assignments = change.edits.map(({ column, to }): Part[] => [
        `${quoteIdentifier(column)} = `,
        assigned(column, to, typeOf),
      ])
      return [
        `UPDATE ${table}\nSET `,
        ...separate(assignments, ",\n    "),
        ...whereParts(key, original, typeOf),
        "\nRETURNING *",
      ]
    }
    case "delete":
      return [`DELETE FROM ${table}`, ...whereParts(key, original, typeOf)]
  }
}

function insertParts(table: string, { values }: InsertChange, typeOf: shared.TypeOf): Part[] {
  if (values.length === 0) {
    return [`INSERT INTO ${table} ${defaultRow}\nRETURNING *`]
  }
  const columns = values.map(({ column }) => quoteIdentifier(column)).join(", ")
  const assignments = values.map(({ column, to }) => [assigned(column, to, typeOf)])
  return [
    `INSERT INTO ${table} (${columns})\nVALUES (`,
    ...separate(assignments, ", "),
    ")\nRETURNING *",
  ]
}

function assigned(column: string, to: NewValue, typeOf: shared.TypeOf): Part {
  return to.kind === "default" ? "DEFAULT" : { column, value: to.value, typeOid: typeOf(column) }
}

function whereParts(
  key: readonly OriginalValue[],
  original: readonly OriginalValue[],
  typeOf: shared.TypeOf,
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

function sameValueParts(one: OriginalValue, typeOf: shared.TypeOf): Part[] {
  return compareParts(one, "IS NOT DISTINCT FROM", typeOf)
}

function compareParts(
  { column, value }: OriginalValue,
  operator: string,
  typeOf: shared.TypeOf,
): Part[] {
  const typeOid = typeOf(column)
  const cast = comparedAsText.has(typeOid) ? "::text" : ""
  return [`${quoteIdentifier(column)}${cast} ${operator} `, { column, value, typeOid }]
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
