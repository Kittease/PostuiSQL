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
import { liveCellRenderer } from "../grid/cells.ts"
import { type ColumnKeys, columnOf, type GridColumn } from "../grid/columns.ts"
import { Grid } from "../grid/grid.ts"
import type { App } from "../panel.ts"
import type { RowSource, SourceColumn } from "../queue/projection.ts"
import { queueGutter } from "../queued-rows.ts"

/** How the rows are read and drawn. */
export interface RowsOptions {
  readonly windowSize: number
  /** The grid that was there, when it was about the same buffer. */
  readonly previous: Grid | null
  /** Whether that grid had the rows of the same statement: the cursor then stays in place. */
  readonly again: boolean
}

/** Puts the rows of a source in the Results tab. What was there must be closed. */
export function showRows(
  app: App,
  connection: Connection,
  source: DataSource,
  { windowSize, previous, again }: RowsOptions,
): void {
  const { state, services } = app
  const { fields, sql } = source
  const types = createTypeRegistry(connection.types)
  const grid = new Grid({
    source,
    columns: columnsOf(fields, types, null),
    windowSize,
    run: app.run,
    cell: liveCellRenderer(() => state.settings.ui.nullText),
    // The sources are only known later.
    gutter: (index, row) => queueGutter(state.queue, state.sources)(index, row),
    choices: previous?.choices,
    count: {
      // In a transaction, the server would end the count even once it is given up.
      mayCount: () =>
        !state.run.running && state.busy.length === 0 && connection.transactionState === "idle",
      after: (delayMs, callback) => services.clock.after(delayMs, callback),
    },
  })
  if (previous !== null && again) {
    grid.takePlaceOf(previous)
  }
  state.grid = grid
  if (fields.some(({ tableOid }) => tableOid !== 0)) {
    app.run(async () => {
      const catalog = await services.catalog.snapshot(connection)
      if (!grid.isClosed) {
        grid.describe(columnsOf(fields, types, catalog), rowKeyOf(fields, sql, catalog))
        state.sources = sourcesOf(fields, sql, catalog)
      }
    })
  }
}

/** Describes the fields of a result. Without the catalog, no column has a key. */
export function columnsOf(
  fields: readonly Field[],
  types: TypeRegistry,
  catalog: CatalogSnapshot | null,
): GridColumn[] {
  return fields.map((field) => {
    const { kind, typeName } = types.codec(field.typeOid)
    return columnOf(field.name, kind, keysOf(field, catalog), typeName)
  })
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
