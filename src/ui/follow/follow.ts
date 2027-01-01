// Goes from a row to those that a foreign key links to it, in the buffer of their table.
import {
  type Connection,
  type Dialect,
  type NewValue,
  type RelationRef,
  type Value,
  visible,
} from "../../core/index.ts"
import {
  countRowsOf,
  type Link,
  linkedRowsSql,
  linksFrom,
  linksTo,
  type ResultShape,
  rowNumberIn,
  wholeTableSql,
} from "../../db/linked-rows.ts"
import { focusPanel, notify, openObject } from "../actions.ts"
import { contentOf, rememberActive } from "../buffers/buffers.ts"
import { replaceRows } from "../buffers/jumps.ts"
import { busy } from "../busy.ts"
import { select } from "../components/dialog.ts"
import { dialectOf } from "../engine.ts"
import { wasTyped } from "../filter/typed.ts"
import type { Grid } from "../grid/grid.ts"
import type { App } from "../panel.ts"
import { projectRow } from "../queue/projection.ts"
import { readyConnection, runOpened } from "../run/run.ts"
import type { AppState, OpenObject } from "../state.ts"

/** The longest that all the rows of a list are counted, since a table without an index is read whole. */
const countLimitMs = 5000

/** What the rows of the grid are, or null when the catalog is not known: the user is told then. */
function shapeOf(state: AppState, { fields, source }: Grid): ResultShape | null {
  const { snapshot } = state.schema
  if (snapshot === null) {
    notify(
      state,
      "The foreign keys are not known yet. Press R in the Schema panel to read them.",
      "warning",
    )
    return null
  }
  return { fields, sql: source.sql, catalog: snapshot }
}

/** Whether the cursor is on a row that was read, or on a new one. The user is told when it is not. */
function isOnRow(state: AppState, grid: Grid): boolean {
  if (grid.newRow !== null) {
    return true
  }
  if (grid.rowCount === 0) {
    notify(state, "There is no row to start from.")
    return false
  }
  if (grid.isCounting || grid.rowAt(grid.row) === undefined) {
    notify(state, "This row is not read yet. Wait a moment, then try again.", "warning")
    return false
  }
  return true
}

/** The value that the grid shows in a column of the row under the cursor: the queued one, if any. */
function shownValue(state: AppState, grid: Grid, index: number): NewValue {
  const { newRow } = grid
  if (newRow !== null) {
    return newRow.overlay.get(index) ?? { kind: "default" }
  }
  const row = grid.rowAt(grid.row) ?? []
  const queued = projectRow(state.queue, state.sources, row).overlay.get(index)
  return queued ?? { kind: "value", value: row[index] ?? null }
}

/** A link with the values of a row: the statement of the rows it leads to, or why there are none. */
interface Lead {
  readonly link: Link
  readonly sql: string
  /** A sentence, or null when the link can be followed. */
  readonly problem: string | null
}

/** Reads the values of a link in the row under the cursor. */
function leadOf(
  link: Link,
  valueAt: (index: number) => NewValue,
  whenNull: string,
  dialect: Dialect,
  { catalog }: ResultShape,
): Lead {
  if (link.problem !== null) {
    return { link, sql: "", problem: link.problem }
  }
  const values: Value[] = []
  for (const { from, field } of link.pairs) {
    const found = valueAt(field)
    if (found.kind === "default") {
      const problem = `${from} takes its default here, which is not known before the row is added.`
      return { link, sql: "", problem }
    }
    if (found.value === null) {
      return { link, sql: "", problem: `${from} is NULL here, so ${whenNull}.` }
    }
    values.push(found.value)
  }
  const rowNumber = rowNumberIn(catalog, link.relation)
  return { link, sql: linkedRowsSql(link, values, dialect, rowNumber), problem: null }
}

/**
 * Shows the rows of a table that a statement keeps, in the buffer of the table. The statement replaces
 * the one of the buffer, filters and sort included. When the user typed something there, it stays, and
 * the rows get a buffer of their own.
 */
function openRows(app: App, relation: RelationRef, sql: string): void {
  const { state } = app
  if (readyConnection(state) === null) {
    return
  }
  const open: OpenObject = {
    kind: "table",
    relation: { schema: relation.schema, name: relation.name },
  }
  const text = `${sql};`
  const contents = state.buffers.list.map((buffer) => contentOf(state, buffer))
  const own = contents.find(
    ({ open: other }) =>
      other?.kind === "table" &&
      other.relation.schema === relation.schema &&
      other.relation.name === relation.name,
  )
  if (own !== undefined && wasTyped(own.editor, own.filter, dialectOf(state))) {
    openObject(state, { kind: "query", title: relation.name }, text)
    focusPanel(state, "results")
    runOpened(app)
    const name = visible(relation.name)
    notify(state, `The SQL that you typed for ${name} stays: these rows are in another buffer.`)
    return
  }
  const isShown = own !== undefined && own.grid !== null && own.editor.vim.buffer.text === text
  const { active } = state.buffers
  const isNew = openObject(state, open)
  state.tab = "results"
  focusPanel(state, "results")
  if (isShown) {
    if (state.buffers.active === active) {
      notify(state, "These rows are already shown.")
    }
    return
  }
  if (!isNew && state.buffers.active === active) {
    // Other rows of the same table: `Ctrl+o` goes back to those there are now.
    rememberActive(state)
  }
  // `X` gives the whole table back.
  const rowNumber = rowNumberIn(state.schema.snapshot, relation)
  state.filter.originals.set(sql, wholeTableSql(relation, dialectOf(state), rowNumber))
  replaceRows(app, { text, values: {}, row: 0, column: 0 })
}

/** How a list names a table: with its schema when it is not the one of the row. */
function tableName(relation: RelationRef, schema: string): string {
  return relation.schema === schema ? relation.name : `${relation.schema}.${relation.name}`
}

/** Opens the row that the foreign key under the cursor points to. */
export function followForeignKey(app: App): void {
  const { state } = app
  const { grid } = state
  const shape = grid === null ? null : shapeOf(state, grid)
  if (grid === null || shape === null || !isOnRow(state, grid)) {
    return
  }
  const name = grid.fields[grid.column]?.name ?? ""
  const dialect = dialectOf(state)
  const links = linksFrom(shape, grid.column, dialect)
  const leads = links.map((link) =>
    leadOf(
      link,
      (index) => shownValue(state, grid, index),
      "there is nothing to follow",
      dialect,
      shape,
    ),
  )
  const open = leads.filter(({ problem }) => problem === null)
  const [first] = open
  if (first === undefined) {
    const problem = leads[0]?.problem ?? `${name} has no foreign key to follow.`
    notify(state, visible(problem))
    return
  }
  if (open.length === 1) {
    openRows(app, first.link.relation, first.sql)
    return
  }
  const schema = first.link.relation.schema
  const options = open.map(({ link }, index) => ({
    value: String(index),
    label: visible(`${tableName(link.relation, schema)} · ${link.columns.join(", ")}`),
  }))
  app.run(async () => {
    const picked = await select(app, { title: visible(`Follow ${name}`), options })
    const lead = picked === null ? undefined : open[Number(picked)]
    if (lead !== undefined) {
      openRows(app, lead.link.relation, lead.sql)
    }
  })
}

/** Counts the rows of each statement, or gives null for those that could not be counted. */
async function countLeads(
  app: App,
  connection: Connection,
  leads: readonly Lead[],
): Promise<(number | null)[]> {
  if (connection.transactionState !== "idle") {
    // A failure there would end the transaction of the user.
    return leads.map((): number | null => null)
  }
  const { clock } = app.services
  app.state.grid?.stopCounting()
  return busy(app, { label: "Counting the referencing rows" }, async (signal) => {
    const end = clock.now() + countLimitMs
    const counts: (number | null)[] = []
    for (const { sql } of leads) {
      const timeoutMs = end - clock.now()
      counts.push(timeoutMs <= 0 ? null : await countRowsOf(connection, sql, { signal, timeoutMs }))
    }
    return counts
  })
}

function describeCount(count: number | null): string {
  return count === null ? "not counted" : count === 1 ? "1 row" : `${count} rows`
}

/** Lists the tables with a foreign key to the row under the cursor, and opens the rows of one. */
export function listReferencing(app: App): void {
  const { state } = app
  const { grid } = state
  const shape = grid === null ? null : shapeOf(state, grid)
  if (grid === null || shape === null || !isOnRow(state, grid)) {
    return
  }
  if (grid.newRow !== null) {
    notify(state, "The table does not have this new row yet, so nothing references it.")
    return
  }
  const dialect = dialectOf(state)
  const table = linksTo(shape, grid.column, dialect)
  if (table === null) {
    notify(state, "This column is not from a table. Go to a column of one, then try again.")
    return
  }
  const { relation } = table
  if (table.links.length === 0) {
    notify(state, `No table has a foreign key to ${visible(relation.name)}.`)
    return
  }
  const row = grid.rowAt(grid.row) ?? []
  // What the server has: a queued value is not referenced yet.
  const leads = table.links.map((link) =>
    leadOf(
      link,
      (index) => ({ kind: "value", value: row[index] ?? null }),
      "nothing references this row",
      dialect,
      shape,
    ),
  )
  const open = leads.filter(({ problem }) => problem === null)
  const problem = leads.find((lead) => lead.problem !== null)?.problem ?? null
  if (open.length === 0) {
    notify(state, visible(problem ?? ""))
    return
  }
  const connection = readyConnection(state)
  if (connection === null) {
    return
  }
  app.run(async () => {
    const counts = await countLeads(app, connection, open)
    if (grid.isClosed) {
      // The rows were replaced meanwhile.
      return
    }
    const options = open.map(({ link }, index) => ({
      value: String(index),
      label: visible(
        [
          tableName(link.relation, relation.schema),
          link.columns.join(", "),
          describeCount(counts[index] ?? null),
        ].join(" · "),
      ),
    }))
    const filled = counts.findIndex((count) => count !== null && count > 0)
    const picked = await select(app, {
      title: visible(`Rows that reference ${relation.name}`),
      message: problem === null ? "" : visible(`Some are left out. ${problem}`),
      options,
      value: String(Math.max(0, filled)),
    })
    const lead = picked === null ? undefined : open[Number(picked)]
    if (lead !== undefined) {
      openRows(app, lead.link.relation, lead.sql)
    }
  })
}
