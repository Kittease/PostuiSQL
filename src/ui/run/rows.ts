// Shows the rows of a statement in the grid. They are on the screen before the catalog tells the keys
// of their tables, which it may first have to read.
import type {
  CatalogSnapshot,
  Connection,
  DataSource,
  Field,
  Relation,
  RelationRef,
} from "../../core/index.ts"
import { analyzeEditability, type KeyField } from "../../db/editability.ts"
import { createTypeRegistry, type TypeRegistry } from "../../pg/types/index.ts"
import { relationsRead } from "../../sql/relations-read.ts"
import { type Filters, readFilters, type Sort } from "../../sql/rewrite.ts"
import { chipsOf } from "../filter/chips.ts"
import { liveCellRenderer } from "../grid/cells.ts"
import { type ColumnKeys, columnOf, type GridColumn } from "../grid/columns.ts"
import { Grid } from "../grid/grid.ts"
import type { App } from "../panel.ts"
import type { RowSource, SourceColumn } from "../queue/projection.ts"
import { queuedChanges, queuedNewRows } from "../queued-rows.ts"

/** How the rows are read and drawn. */
export interface RowsOptions {
  readonly windowSize: number
  /** The grid that was there, when it was about the same buffer. */
  readonly previous: Grid | null
  /**
   * What the cursor keeps of its place in that grid: all of it when it had the rows of the same
   * statement, the column when these were only filtered or sorted.
   */
  readonly keep: "cell" | "column" | null
  /** The statement as the user wrote it, to show its filters and its sort. */
  readonly statement: string
}

/** Puts the rows of a source in the Results tab. What was there must be closed. */
export function showRows(
  app: App,
  connection: Connection,
  source: DataSource,
  { windowSize, previous, keep, statement }: RowsOptions,
): void {
  const { state, services } = app
  const { fields, sql } = source
  const types = createTypeRegistry(connection.types)
  const filters: Filters = readFilters(statement) ?? { conditions: [], sorts: [] }
  const { sorts } = filters
  state.filter.chips = chipsOf(statement, sorts)
  // Set once the catalog tells that rows can be added to the table they come from.
  let insertable: RowSource | null = null
  const grid = new Grid({
    source,
    columns: columnsOf(fields, types, null, sorts),
    windowSize,
    run: app.run,
    cell: liveCellRenderer(() => state.settings.ui.nullText),
    // The sources are only known later.
    changes: (row) => queuedChanges(state.queue, state.sources)(row),
    newRows: queuedNewRows(state.queue, () => insertable),
    choices: previous?.choices,
    count: {
      // In a transaction, the server would end the count even once it is given up.
      mayCount: () =>
        !state.run.running && state.busy.length === 0 && connection.transactionState === "idle",
      after: (delayMs, callback) => services.clock.after(delayMs, callback),
    },
  })
  if (previous !== null && keep === "cell") {
    grid.takePlaceOf(previous)
  } else if (previous !== null && keep === "column") {
    grid.takeColumnOf(previous)
  }
  state.grid = grid
  if (fields.some(({ tableOid }) => tableOid !== 0)) {
    app.run(async () => {
      const catalog = await services.catalog.snapshot(connection)
      if (!grid.isClosed) {
        grid.describe(columnsOf(fields, types, catalog, sorts), rowKeyOf(fields, sql, catalog))
        state.sources = sourcesOf(fields, sql, catalog)
        insertable = rowTargetOf(fields, sql, catalog).source
      }
    })
  }
}

/** Describes the fields of a result. Without the catalog, no column has a key. */
export function columnsOf(
  fields: readonly Field[],
  types: TypeRegistry,
  catalog: CatalogSnapshot | null,
  sorts: readonly Sort[],
): GridColumn[] {
  return fields.map((field) => {
    const { kind, typeName } = types.codec(field.typeOid)
    const sort = directionOf(field.name, sorts)
    return columnOf(field.name, kind, keysOf(field, catalog), typeName, sort)
  })
}

/** How a statement sorts its rows by a column, or null when it does not. */
function directionOf(name: string, sorts: readonly Sort[]): GridColumn["sort"] {
  for (const sort of sorts) {
    if (sort.kind === "column" && sort.column === name) {
      return sort.descending ? "descending" : "ascending"
    }
  }
  return null
}

/** The keys of the table that the column of a field belongs to, whatever the query names it. */
function keysOf(field: Field, catalog: CatalogSnapshot | null): ColumnKeys {
  const relation = catalog?.relations.find(({ oid }) => oid === field.tableOid)
  const name = columnName(field, relation)
  if (catalog === null || relation === undefined || name === null) {
    return { primary: false, foreign: false }
  }
  const foreign = catalog.foreignKeys.some(
    ({ from, columns }) =>
      from.schema === relation.schema && from.name === relation.name && columns.includes(name),
  )
  return { primary: relation.primaryKey?.columns.includes(name) ?? false, foreign }
}

function columnName({ columnNumber }: Field, relation: Relation | undefined): string | null {
  return relation?.columns.find(({ number }) => number === columnNumber)?.name ?? null
}

/**
 * Where the primary key is in the rows of a result, when it names each of them: a join can give the
 * same row of a table more than once.
 */
export function rowKeyOf(
  fields: readonly Field[],
  sql: string,
  catalog: CatalogSnapshot,
): number[] {
  const { rows } = analyzeEditability(fields, sql, catalog)
  return rows.kind === "editable" && relationsRead(sql).length === 1
    ? rows.key.map(({ field }) => field)
    : []
}

/** Where the rows of a result can be added and deleted. */
export interface RowsTarget {
  /** Where the columns of the table are in the result, or null when `lock` is set. */
  readonly source: RowSource | null
  readonly table: Relation | null
  /** Why rows cannot be added nor deleted, without a final period, or null when they can. */
  readonly lock: string | null
}

/** Finds the table where the rows of a result can be added and deleted. */
export function rowTargetOf(
  fields: readonly Field[],
  sql: string,
  catalog: CatalogSnapshot,
): RowsTarget {
  const { rows } = analyzeEditability(fields, sql, catalog)
  if (rows.kind === "locked") {
    return { source: null, table: null, lock: rows.reason }
  }
  const { schema, name } = rows.relation
  const table = catalog.relations.find((one) => one.schema === schema && one.name === name) ?? null
  return { source: sourceOf(rows.relation, rows.key, fields, catalog), table, lock: null }
}

/** The tables whose rows can be told apart in a result, for the queue to find them. */
export function sourcesOf(
  fields: readonly Field[],
  sql: string,
  catalog: CatalogSnapshot,
): RowSource[] {
  const sources: RowSource[] = []
  const { columns, rows } = analyzeEditability(fields, sql, catalog)
  for (const target of [...columns, rows]) {
    if (target.kind === "editable") {
      const { relation, key } = target
      const { schema, name } = relation
      if (!sources.some((one) => one.relation.schema === schema && one.relation.name === name)) {
        sources.push(sourceOf(relation, key, fields, catalog))
      }
    }
  }
  return sources
}

function sourceOf(
  { schema, name }: RelationRef,
  key: readonly KeyField[],
  fields: readonly Field[],
  catalog: CatalogSnapshot,
): RowSource {
  const relation = catalog.relations.find((one) => one.schema === schema && one.name === name)
  const columns: SourceColumn[] = []
  for (const [index, field] of fields.entries()) {
    const column = field.tableOid === relation?.oid ? columnName(field, relation) : null
    if (column !== null) {
      columns.push({ column, index })
    }
  }
  return {
    relation: { schema, name },
    key: key.map(({ column, field }): SourceColumn => ({ column, index: field })),
    columns,
  }
}
