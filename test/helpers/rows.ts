// Shows the rows of a statement in the grid, as running it does.
import { analyzeEditability } from "../../src/db/editability.ts"
import { createTypeRegistry } from "../../src/pg/types/index.ts"
import { focusPanel } from "../../src/ui/actions.ts"
import { columnOf } from "../../src/ui/grid/columns.ts"
import { Grid } from "../../src/ui/grid/grid.ts"
import type { App } from "../../src/ui/panel.ts"
import type { RowSource, SourceColumn } from "../../src/ui/queue/projection.ts"
import { queuedChanges } from "../../src/ui/queued-rows.ts"
import { closeResults } from "../../src/ui/run/run.ts"

/** Reads a statement on the open connection, and gives its rows the focus. */
export async function showRows(app: App, sql: string): Promise<void> {
  const { state, services } = app
  const { connection } = state.session
  if (connection === null) {
    throw new Error("Connect first.")
  }
  const { windowSize } = state.settings.grid
  const source = await services.data.open(connection, sql, [], { windowSize })
  const snapshot = await services.catalog.snapshot(connection)
  const { columns: targets } = analyzeEditability(source.fields, sql, snapshot)
  const sources: RowSource[] = []
  for (const target of targets) {
    if (target.kind === "locked") {
      continue
    }
    const { relation } = target
    const isSame = (other: typeof target.relation) =>
      other.schema === relation.schema && other.name === relation.name
    if (sources.some((one) => isSame(one.relation))) {
      continue
    }
    const columns: SourceColumn[] = []
    for (const [index, one] of targets.entries()) {
      if (one.kind === "editable" && isSame(one.relation)) {
        columns.push({ column: one.column, index })
      }
    }
    const key = target.key.map(({ column, field }): SourceColumn => ({ column, index: field }))
    sources.push({ relation, key, columns })
  }
  const types = createTypeRegistry(connection.types)
  const columns = source.fields.map(({ name, typeOid }) =>
    columnOf(name, types.codec(typeOid).kind, { primary: false, foreign: false }),
  )
  closeResults(app)
  state.sources = sources
  const changes = queuedChanges(state.queue, sources)
  state.grid = new Grid({ source, columns, windowSize, run: app.run, changes })
  focusPanel(state, "results")
}
