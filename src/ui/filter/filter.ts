// Filters and sorts the rows of the Results tab. The statement they come from is edited in the SQL
// panel, as one undo step, then runs again.
import {
  type Field,
  quoteIdentifier,
  quoteLiteral,
  RefusedError,
  type Value,
} from "../../core/index.ts"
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
import { isModified } from "../editor/editor.ts"
import type { Grid } from "../grid/grid.ts"
import type { App } from "../panel.ts"
import { readyConnection, runFiltered } from "../run/run.ts"
import type { AppState } from "../state.ts"

/** The longest value written in a condition, in characters. A longer one would bury the SQL. */
export const longestValue = 10_000

/**
 * The types that PostgreSQL cannot sort, and whose `=` does not exist or compares something else,
 * such as the area of a box: json, xml, jsonpath, refcursor, point, path, box, polygon and circle,
 * and the arrays of each.
 */
export const unorderedTypes: ReadonlySet<number> = new Set([
  114, 199, 142, 143, 4072, 4073, 1790, 2201, 600, 1017, 602, 1019, 603, 1020, 604, 1027, 718, 719,
])

/** The first statement of the SQL panel with that text. The one under the cursor comes first. */
function findStatement({ editor }: AppState, sql: string): Statement | null {
  const { buffer } = editor.vim
  const { text } = buffer
  const here = statementAt(text, buffer.offsetAt(buffer.cursor))
  return here?.text === sql
    ? here
    : (splitStatements(text).find((statement) => statement.text === sql) ?? null)
}

/** The text of the statement that gave the rows on the screen, or null without rows. */
function sqlOfRows({ grid, run }: AppState): string | null {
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

/**
 * Whether the user typed in the SQL panel. The filters and the sort that were added to its
 * statements by the functions of this file do not count.
 */
export function wasTyped({ editor, filter }: AppState): boolean {
  if (!isModified(editor)) {
    return false
  }
  const { text } = editor.vim.buffer
  let before = ""
  let from = 0
  for (const statement of splitStatements(text)) {
    before += text.slice(from, statement.start)
    before += filter.originals.get(statement.text) ?? statement.text
    from = statement.end
  }
  return before + text.slice(from) !== editor.saved.join("\n")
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
  if (field === null || readyConnection(state) === null) {
    return
  }
  const { name, typeOid } = field
  if (unorderedTypes.has(typeOid)) {
    notify(state, `PostgreSQL has no order for the type of "${name}".`, "warning")
    return
  }
  const statement = requireStatement(state)
  if (statement === null) {
    return
  }
  const change = (sql: string): string => {
    const sorts = readFilters(sql)?.sorts ?? []
    const index = sorts.findIndex((sort) => sort.kind === "column" && sort.column === name)
    if (index < 0) {
      return addSort(sql, { kind: "column", column: name, descending: false })
    }
    const sort = sorts[index]
    return sort?.kind === "column" && !sort.descending
      ? replaceSort(sql, index, { kind: "column", column: name, descending: true })
      : removeSort(sql, index)
  }
  rewrite(app, statement, change, { ofRows: true, unchanged: "The sort did not change." })
}

/** The condition that a column has this value. */
function conditionOf({ name, typeOid }: Field, value: Value): Condition {
  return value !== null && unorderedTypes.has(typeOid)
    ? { kind: "raw", sql: `${quoteIdentifier(name)}::text = ${quoteLiteral(value)}` }
    : { kind: "column", column: name, operator: "=", values: [value], typeOid }
}

/** Keeps only the rows that have the value under the cursor in its column. */
export function filterByValue(app: App): void {
  const { state } = app
  const { grid } = state
  const field = grid === null ? null : fieldOf(state, grid)
  if (grid === null || field === null || readyConnection(state) === null) {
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
  const change = (sql: string): string => {
    const filtered = addCondition(sql, conditionOf(field, value))
    const added = conditionTexts(filtered).at(-1) ?? ""
    return conditionTexts(sql).includes(added) ? sql : filtered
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
  const change = (sql: string) => state.filter.originals.get(sql) ?? clearFilters(sql)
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
  const statement = ofRows ?? statementAt(buffer.text, buffer.offsetAt(buffer.cursor)) ?? null
  if (statement === null) {
    notify(state, "There is no statement to filter. Write one in the SQL panel first.", "warning")
    return
  }
  rewrite(app, statement, (sql) => addCondition(sql, { kind: "raw", sql: condition }), {
    ofRows: ofRows !== null,
    unchanged: "The filter did not change.",
  })
}
