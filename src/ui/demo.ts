// What the demo shows at start, until tables can be opened from the panels.
import {
  type ConnectionTarget,
  defaultSettings,
  quoteIdentifier,
  type RelationRef,
} from "../core/index.ts"
import { focusPanel, openObject } from "./actions.ts"
import type { GridColumn } from "./grid/columns.ts"
import { Grid } from "./grid/grid.ts"
import type { App } from "./panel.ts"

const sample: RelationRef = { schema: "public", name: "orders" }

/** The OIDs of the numeric types of the sample, whose values are aligned on the right. */
const numbers: readonly number[] = [20, 23, 1700]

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
  const columns = source.fields.map(
    (field): GridColumn => ({
      name: field.name,
      align: numbers.includes(field.typeOid) ? "right" : "left",
      key: primary.includes(field.name) ? "pk" : foreign.includes(field.name) ? "fk" : null,
      sort: null,
    }),
  )
  state.profile = profile
  openObject(state, { kind: "table", relation: sample }, sql)
  const { windowSize } = defaultSettings.grid
  state.grid = new Grid({ source, columns, windowSize, run: app.run })
  focusPanel(state, "results")
}
