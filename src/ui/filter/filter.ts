// Filters and sorts the rows of the Results tab. The statement they come from is edited in the SQL
// panel, as one undo step, then runs again.
import {
  type Dialect,
  type Field,
  RefusedError,
  type TypeRegistry,
  type Value,
} from "../../core/index.ts"
import { engineOf, typesOf } from "../../engines/index.ts"
import { nameKey } from "../../sql/completion-scope.ts"
import {
  addCondition,
  addSort,
  type Condition,
  clearFilters,
  conditionTexts,
  readFilters,
  removeSort,
  replaceSort,
} from "../../sql/rewrite.ts"
import { type Statement, splitStatements, statementAt } from "../../sql/statements.ts"
import { notify } from "../actions.ts"
import { dialectOf } from "../engine.ts"
import type { Grid } from "../grid/grid.ts"
import type { App } from "../panel.ts"
import { readyConnection, runFiltered } from "../run/run.ts"
import type { AppState } from "../state.ts"

/** The longest value written in a condition, in characters. A longer one would bury the SQL. */
export const longestValue = 10_000

/** The first statement of the SQL panel with that text. The one under the cursor comes first. */
function findStatement(state: AppState, sql: string): Statement | null {
  const { buffer } = state.editor.vim
  const dialect = dialectOf(state)
  const { text } = buffer
  const here = statementAt(text, buffer.offsetAt(buffer.cursor), dialect)
  return here?.text === sql
    ? here
    : (splitStatements(text, dialect).find((statement) => statement.text === sql) ?? null)
}

/** The text of the statement that gave the rows on the screen, or null without rows. */
export function sqlOfRows({ grid, run }: AppState): string | null {
  return grid === null ? null : (run.results.at(-1)?.sql ?? null)
}

/**
 * The statement of the rows in the SQL panel, or what a filter made of it when that did not run.
 * Null when the SQL panel has neither any more.
 */
function statementOfRows(state: AppState): Statement | null {
  const shown = sqlOfRows(state)
  if (shown === null) {
    return null
  }
  const { written } = state.filter
  const next = written !== null && written.rows === shown ? written.sql : null
  return findStatement(state, shown) ?? (next === null ? null : findStatement(state, next))
}

/** The same, for a key of the grid: tells the user when there is none. */
export function requireStatement(state: AppState): Statement | null {
  const statement = statementOfRows(state)
  if (statement === null) {
    notify(
      state,
      "The SQL panel no longer has the statement of these rows. Run it there, then try again.",
      "warning",
    )
  }
  return statement
}

/**
 * Puts another statement in place of one of the SQL panel, and runs it.
 *
 * @param unchanged what to say when `change` gives the same text back: nothing runs then.
 */
export function rewrite(
  app: App,
  statement: Statement,
  change: (sql: string) => string,
  { ofRows, unchanged }: { readonly ofRows: boolean; readonly unchanged: string },
): void {
  const { state } = app
  const { text, start, end } = statement
  let next: string
  try {
    next = change(text)
  } catch (error) {
    if (error instanceof RefusedError) {
      notify(state, error.message, "warning")
      return
    }
    throw error
  }
  if (next === text) {
    notify(state, unchanged)
    return
  }
  const { originals } = state.filter
  const original = originals.get(text) ?? text
  if (next === original) {
    originals.delete(next)
  } else {
    originals.set(next, original)
  }
  const shown = sqlOfRows(state)
  state.filter.written = ofRows && shown !== null ? { sql: next, rows: shown } : null
  const { vim } = state.editor
  const whole = vim.buffer.text
  vim.settle()
  vim.replaceText(whole.slice(0, start) + next + whole.slice(end))
  runFiltered(app, start, ofRows)
}

/** The column under the cursor, unless its name could mean another one: the user is told then. */
function fieldOf(state: AppState, grid: Grid): Field | null {
  const field = grid.fields[grid.column]
  if (field === undefined) {
    return null
  }
  if (grid.fields.filter(({ name }) => name === field.name).length > 1) {
    notify(
      state,
      `Several columns are named "${field.name}". Give this one another name with AS, then run it again.`,
      "warning",
    )
    return null
  }
  return field
}

/**
 * Sorts the rows by the column under the cursor: ascending, then descending, then no longer. The
 * columns they are already sorted by stay more important.
 */
export function cycleSort(app: App): void {
  const { state } = app
  const { grid } = state
  const field = grid === null ? null : fieldOf(state, grid)
  const connection = field === null ? null : readyConnection(state)
  if (field === null || connection === null) {
    return
  }
  const { name, typeOid } = field
  const { name: engineName, dialect } = engineOf(connection.target)
  if (!typesOf(connection).isOrdered(typeOid)) {
    notify(state, `${engineName} has no order for the type of "${name}".`, "warning")
    return
  }
  const statement = requireStatement(state)
  if (statement === null) {
    return
  }
  const change = (sql: string): string => {
    const sorts = readFilters(sql, dialect)?.sorts ?? []
    const index = sorts.findIndex(
      (sort) => sort.kind === "column" && nameKey(sort.column, dialect) === nameKey(name, dialect),
    )
    if (index < 0) {
      return addSort(sql, { kind: "column", column: name, descending: false }, dialect)
    }
    const sort = sorts[index]
    return sort?.kind === "column" && !sort.descending
      ? replaceSort(sql, index, { kind: "column", column: name, descending: true }, dialect)
      : removeSort(sql, index, dialect)
  }
  rewrite(app, statement, change, { ofRows: true, unchanged: "The sort did not change." })
}

/** The condition that a column has this value. */
function conditionOf(
  { name, typeOid }: Field,
  value: Value,
  types: TypeRegistry,
  dialect: Dialect,
): Condition {
  if (value === null || types.isOrdered(typeOid)) {
    return { kind: "column", column: name, operator: "=", values: [value], typeOid }
  }
  // The type of the column would write the value as something else than a text.
  const text = dialect.asText(dialect.quoteIdentifier(name), null)
  return { kind: "raw", sql: `${text} = ${dialect.literal(value, 0, "condition")}` }
}

/** Keeps only the rows that have the value under the cursor in its column. */
export function filterByValue(app: App): void {
  const { state } = app
  const { grid } = state
  const field = grid === null ? null : fieldOf(state, grid)
  const connection = field === null ? null : readyConnection(state)
  if (grid === null || field === null || connection === null) {
    return
  }
  if (grid.newRow !== null) {
    notify(state, "The table does not have this new row yet: filter by the value of another one.")
    return
  }
  if (grid.rowCount === 0) {
    notify(state, "There is no value to filter by.")
    return
  }
  const row = grid.rowAt(grid.row)
  if (grid.isCounting || row === undefined) {
    notify(state, "This row is not read yet. Wait a moment, then try again.", "warning")
    return
  }
  const value = row[grid.column] ?? null
  if (value !== null && value.length > longestValue) {
    notify(state, "This value is too long to filter by. Write a condition with :where.", "warning")
    return
  }
  const statement = requireStatement(state)
  if (statement === null) {
    return
  }
  const { dialect } = engineOf(connection.target)
  const condition = conditionOf(field, value, typesOf(connection), dialect)
  const change = (sql: string): string => {
    const filtered = addCondition(sql, condition, dialect)
    const added = conditionTexts(filtered, dialect).at(-1) ?? ""
    return conditionTexts(sql, dialect).includes(added) ? sql : filtered
  }
  const unchanged = "The rows are already filtered by this value."
  rewrite(app, statement, change, { ofRows: true, unchanged })
}

/**
 * Takes the filters and the sort out of the statement of the rows: gives back the one there was
 * before the functions of this file changed it. When they did not, removes the
 * conditions and the sort that the user typed.
 */
export function clearAll(app: App): void {
  const { state } = app
  if (readyConnection(state) === null) {
    return
  }
  const statement = requireStatement(state)
  if (statement === null) {
    return
  }
  const dialect = dialectOf(state)
  const change = (sql: string) => state.filter.originals.get(sql) ?? clearFilters(sql, dialect)
  rewrite(app, statement, change, {
    ofRows: true,
    unchanged: "There is no filter and no sort to clear.",
  })
}

/**
 * Adds a condition written in SQL to the statement of the rows. When the SQL panel no longer has
 * it, to the one under the cursor there.
 */
export function filterWhere(app: App, condition: string): void {
  const { state } = app
  if (readyConnection(state) === null) {
    return
  }
  const { buffer } = state.editor.vim
  const ofRows = statementOfRows(state)
  const dialect = dialectOf(state)
  const cursor = buffer.offsetAt(buffer.cursor)
  const statement = ofRows ?? statementAt(buffer.text, cursor, dialect) ?? null
  if (statement === null) {
    notify(state, "There is no statement to filter. Write one in the SQL panel first.", "warning")
    return
  }
  rewrite(app, statement, (sql) => addCondition(sql, { kind: "raw", sql: condition }, dialect), {
    ofRows: ofRows !== null,
    unchanged: "The filter did not change.",
  })
}
