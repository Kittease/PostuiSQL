// The SQL of the change queue for MySQL and MariaDB. What the queue comes to is in
// `src/db/changeset.ts`. Neither has `RETURNING` for an update, so a row that was written is read
// again by its key.
import type {
  Change,
  ChangeCatalog,
  ChangeSet,
  ChangeStatement,
  ComparisonQuery,
  Dialect,
  InsertChange,
  NewValue,
  OriginalValue,
  Relation,
  RelationRef,
} from "../../core/index.ts"
import { type Part, type RenderedSql, render, separate } from "../../db/change-parts.ts"
import * as shared from "../../db/changeset.ts"
import { nowWord } from "./codecs.ts"
import { assignedParts, sameKeyParts, sameValueParts } from "./value-parts.ts"

/** The SQL of the change queue of one of the two engines. */
export interface ChangeSql {
  readonly dialect: Dialect
  /** `Engine.buildChanges`. What cannot be undone is written last. */
  readonly buildChangeSet: (changes: readonly Change[], catalog: ChangeCatalog) => ChangeSet
  /** `Engine.buildComparison`. It reads the row as it is now, and not as the transaction saw it. */
  readonly buildComparison: (statement: ChangeStatement, catalog: ChangeCatalog) => ComparisonQuery
  /** Reads the whole row that has a key. */
  readonly buildReading: (
    relation: RelationRef,
    key: readonly OriginalValue[],
    catalog: ChangeCatalog,
  ) => ComparisonQuery
}

/** Writes the SQL of the change queue with the names and the literals of a dialect. */
export function createChanges(dialect: Dialect): ChangeSql {
  const { quoteIdentifier, relationName, defaultRow } = dialect

  const assigned = (column: string, to: NewValue, typeOf: shared.TypeOf): Part[] =>
    to.kind === "default" ? ["DEFAULT"] : assignedParts(column, to.value, typeOf(column))

  const sameValue = ({ column, value }: OriginalValue, typeOf: shared.TypeOf): Part[] =>
    sameValueParts(quoteIdentifier(column), column, value, typeOf(column))

  const whereParts = (
    key: readonly OriginalValue[],
    original: readonly OriginalValue[],
    typeOf: shared.TypeOf,
  ): Part[] => [
    "\nWHERE ",
    ...separate(
      [
        ...key.map(({ column, value }) =>
          sameKeyParts(quoteIdentifier(column), column, value, typeOf(column)),
        ),
        ...original.map((one) => sameValue(one, typeOf)),
      ],
      "\n  AND ",
    ),
  ]

  const insertParts = (table: string, { values }: InsertChange, typeOf: shared.TypeOf): Part[] =>
    values.length === 0
      ? [`INSERT INTO ${table} ${defaultRow}`]
      : [
          `INSERT INTO ${table} (${values.map(({ column }) => quoteIdentifier(column)).join(", ")})\nVALUES (`,
          ...separate(
            values.map(({ column, to }) => assigned(column, to, typeOf)),
            ", ",
          ),
          ")",
        ]

  const partsOf = (
    { change, key, original }: shared.RowWrite,
    typeOf: shared.TypeOf,
  ): readonly Part[] => {
    const table = relationName(change.relation)
    switch (change.kind) {
      case "insert":
        return insertParts(table, change, typeOf)
      case "update": {
        const assignments = change.edits.map(({ column, to }): Part[] => [
          `${quoteIdentifier(column)} = `,
          ...assigned(column, to, typeOf),
        ])
        return [
          `UPDATE ${table}\nSET `,
          ...separate(assignments, ",\n    "),
          ...whereParts(key, original, typeOf),
        ]
      }
      case "delete":
        return [`DELETE FROM ${table}`, ...whereParts(key, original, typeOf)]
    }
  }

  const writeRow = (row: shared.RowWrite, typeOf: shared.TypeOf): RenderedSql =>
    render(partsOf(row, typeOf), dialect)

  return {
    dialect,
    buildChangeSet: (changes, catalog) => {
      const { statements, warnings } = shared.buildChangeSet(changes, catalog, dialect, writeRow)
      const storages = statements.map(({ relation }) => storageWithoutRollback(relation, catalog))
      // Such a table has no foreign key, so nothing has to come after it.
      return {
        statements: [
          ...statements.filter((_, index) => storages[index] === null),
          ...statements.filter((_, index) => storages[index] !== null),
        ],
        warnings: [...warnings, ...rollbackWarnings(statements, storages, dialect)],
      }
    },
    buildComparison: ({ relation, key, original }, catalog) => {
      const typeOf = shared.columnTypes(catalog)(relation)
      const comparisons = original.map((one): Part[] => [
        "IF(",
        ...sameValue(one, typeOf),
        ", 't', 'f')",
      ])
      const { sql, params } = render(
        [
          "SELECT ",
          ...(comparisons.length === 0 ? ["1"] : separate(comparisons, ", ")),
          ` FROM ${relationName(relation)}`,
          ...whereParts(key, [], typeOf),
          "\nLOCK IN SHARE MODE",
        ],
        dialect,
      )
      return { sql, params }
    },
    buildReading: (relation, key, catalog) => {
      const typeOf = shared.columnTypes(catalog)(relation)
      const { sql, params } = render(
        [`SELECT * FROM ${relationName(relation)}`, ...whereParts(key, [], typeOf)],
        dialect,
      )
      return { sql, params }
    },
  }
}

/** The table that a change is about, or undefined when the catalog does not have it. */
export function findRelation(
  { schema, name }: RelationRef,
  { relations }: ChangeCatalog,
): Relation | undefined {
  return relations.find((one) => one.schema === schema && one.name === name)
}

/** What stores a table that cannot undo a change, such as `MyISAM`, or null for the others. */
export function storageWithoutRollback(
  relation: RelationRef,
  catalog: ChangeCatalog,
): string | null {
  return findRelation(relation, catalog)?.withoutRollback ?? null
}

/** Says once for each storage that the changes to its tables are not all or nothing. */
function rollbackWarnings(
  statements: readonly ChangeStatement[],
  storages: readonly (string | null)[],
  { relationName }: Dialect,
): readonly string[] {
  const tables = new Map<string, Set<string>>()
  for (const [index, { relation }] of statements.entries()) {
    const storage = storages[index] ?? null
    if (storage !== null) {
      const names = tables.get(storage) ?? new Set<string>()
      names.add(relationName(relation))
      tables.set(storage, names)
    }
  }
  return [...tables].map(
    ([storage, names]) =>
      `These changes are not all-or-nothing: ${storage} cannot undo what it wrote in ${[...names].join(", ")}. If one of them fails, those already written there stay.`,
  )
}

/** A value that a column now has, or null when only the server knows it. */
function knownValue(column: string, to: NewValue | undefined): OriginalValue | null {
  return to?.kind === "value" && to.value !== null && to.value !== nowWord
    ? { column, value: to.value }
    : null
}

/**
 * The key of a row after the changes of a statement, or null when only the server knows it.
 *
 * @param lastId the number that the server gave to the row, or null when it gave none.
 */
export function keyAfter(
  statement: ChangeStatement,
  changes: readonly Change[],
  catalog: ChangeCatalog,
  lastId: string | null,
): readonly OriginalValue[] | null {
  const assigned = new Map<string, NewValue>()
  for (const change of changes) {
    if (!statement.changeIds.includes(change.id)) {
      continue
    }
    // Apart, since an edit is not an `Assignment` for the native build: it would be copied.
    if (change.kind === "insert") {
      for (const { column, to } of change.values) {
        assigned.set(column, to)
      }
    } else if (change.kind === "update") {
      for (const { column, to } of change.edits) {
        assigned.set(column, to)
      }
    }
  }
  if (statement.kind !== "insert") {
    return known(
      statement.key.map((one) =>
        assigned.has(one.column) ? knownValue(one.column, assigned.get(one.column)) : one,
      ),
    )
  }
  const relation = findRelation(statement.relation, catalog)
  if (relation === undefined) {
    return null
  }
  const { primaryKey, uniqueKeys, columns } = relation
  const numbered = columns.find(({ identity }) => identity !== null)?.name
  for (const key of [...(primaryKey === null ? [] : [primaryKey]), ...uniqueKeys]) {
    const values = known(
      key.columns.map((column) =>
        column === numbered && lastId !== null
          ? { column, value: lastId }
          : knownValue(column, assigned.get(column)),
      ),
    )
    if (values !== null) {
      return values
    }
  }
  return null
}

/** The values when all of them are known, and there is one. */
function known(values: readonly (OriginalValue | null)[]): readonly OriginalValue[] | null {
  const found = values.flatMap((one) => (one === null ? [] : [one]))
  return found.length === values.length && found.length > 0 ? found : null
}
