// What the demo shows at start, until tables can be opened from the panels.
import {
  type ConnectionTarget,
  defaultSettings,
  quoteIdentifier,
  type RelationRef,
} from "../core/index.ts"
import { createTypeRegistry } from "../pg/types/index.ts"
import { focusPanel, openObject } from "./actions.ts"
import { columnOf } from "./grid/columns.ts"
import { Grid } from "./grid/grid.ts"
import type { App } from "./panel.ts"
import type { SourceColumn } from "./queue/projection.ts"
import { queueGutter } from "./queued-rows.ts"

const sample: RelationRef = { schema: "public", name: "orders" }

/** Connects to the first profile and shows the rows of a table. */
export async function openSample(app: App): Promise<void> {
  const { state, services } = app
  const profiles = await services.config.profiles.list()
  const [profile] = profiles.value
  if (profile === undefined) {
    return
  }
  const { host, port, database, user, sslMode, sslRootCert, readOnly } = profile
  const target: ConnectionTarget = { host, port, database, user, sslMode, sslRootCert, readOnly }
  const connection = await services.connections.connect(target, null)
  const { schema, name } = sample
  const { relations, foreignKeys } = await services.catalog.snapshot(connection)
  const relation = relations.find((one) => one.schema === schema && one.name === name)
  const primary = relation?.primaryKey?.columns ?? []
  const foreign = foreignKeys
    .filter(({ from }) => from.schema === schema && from.name === name)
    .flatMap((key) => key.columns)
  const sql = `SELECT * FROM ${quoteIdentifier(schema)}.${quoteIdentifier(name)};`
  const source = await services.data.open(connection, sql)
  const types = createTypeRegistry(connection.types)
  const columns = source.fields.map(({ name: field, typeOid }) => {
    const { kind, typeName } = types.codec(typeOid)
    const keys = { primary: primary.includes(field), foreign: foreign.includes(field) }
    return columnOf(field, kind, keys, typeName)
  })
  state.profile = profile
  openObject(state, { kind: "table", relation: sample }, sql)
  const { windowSize } = defaultSettings.grid
  const places = source.fields.map((field, index): SourceColumn => ({ column: field.name, index }))
  const key = places.filter(({ column }) => primary.includes(column))
  state.sources = [{ relation: sample, key, columns: places }]
  const gutter = queueGutter(state.queue, state.sources)
  state.grid = new Grid({ source, columns, windowSize, run: app.run, gutter })
  focusPanel(state, "results")
}
