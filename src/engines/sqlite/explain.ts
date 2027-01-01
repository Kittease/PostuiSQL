// Asks SQLite how it would run a statement, with EXPLAIN QUERY PLAN. It gives steps in words, without
// a cost, a time or a count of rows: see https://sqlite.org/eqp.html.
import type { Connection } from "../../core/connection.ts"
import { cancelledError, RefusedError } from "../../core/errors.ts"
import type { PlanNode, ReadPlan, ReadPlanOptions } from "../../core/plan.ts"
import type { Row } from "../../core/result.ts"
import { orAborted } from "../../core/turns.ts"
import { splitStatements } from "../../sql/statements.ts"
import { commandOf } from "./command.ts"
import { sqliteDialect } from "./dialect.ts"

/** What the steps without a parent are put under, as the program `sqlite3` does. */
const rootLabel = "QUERY PLAN"

/** The steps whose name is followed by what they work on, and not by more of their name. */
const named = /^(?:SCAN|SEARCH|CO-ROUTINE|MATERIALIZE|RIGHT-JOIN|BLOOM FILTER)(?= )/

/** A row of the answer. */
interface Step {
  readonly detail: string
  readonly below: Step[]
}

/**
 * Reads the plan of one statement, which does not run. SQLite plans it for the values of `params`:
 * an index can serve `LIKE 'ab%'`, and not `LIKE '%ab'`.
 *
 * Rejects with a `RefusedError` for `analyze`, since SQLite measures nothing, and when `sql` is not
 * one statement that has a plan. Rejects with a `ServerError` when SQLite refuses the statement. It
 * never says where.
 */
export async function readPlan(
  connection: Connection,
  sql: string,
  { analyze, params = [], signal }: ReadPlanOptions,
): Promise<ReadPlan> {
  if (analyze) {
    throw new RefusedError(
      "SQLite does not tell how long the steps of a statement take. Ask for its plan only.",
    )
  }
  const statement = statementOf(sql)
  if (signal?.aborted) {
    throw cancelledError()
  }
  // Without the signal: only the end of the session stops a statement, and the transaction of the
  // user would be lost for a plan that takes a few milliseconds. Nobody waits for it any more.
  const reading = connection.execute(`EXPLAIN QUERY PLAN ${statement}`, params)
  const { rows } = await orAborted(reading, signal)
  if (rows.length === 0) {
    throw new RefusedError(
      "SQLite gives no plan for this statement. A plan only tells how it looks for rows.",
    )
  }
  const root = nodeOf({ detail: rootLabel, below: stepsOf(rows) }, { next: 0 })
  return { text: textOf(rows), plans: [{ root, planningMs: null, executionMs: null, details: [] }] }
}

/** The only statement of a text, or a `RefusedError` that says why it cannot be explained. */
function statementOf(sql: string): string {
  const statements = splitStatements(sql, sqliteDialect)
  const statement = statements.at(0)
  if (statement === undefined) {
    throw new RefusedError("There is no statement to explain. Write one, then try again.")
  }
  if (statements.length > 1) {
    throw new RefusedError("Only one statement can be explained at a time. Select one of them.")
  }
  switch (commandOf(statement.text)) {
    case "EXPLAIN":
      throw new RefusedError("This statement is an EXPLAIN already. Remove that word, or run it.")
    case "PRAGMA":
      // `EXPLAIN PRAGMA foreign_keys = 0` turns them off.
      throw new RefusedError(
        "A PRAGMA has no plan, and SQLite would apply it. Run it instead of explaining it.",
      )
    default:
      return statement.text
  }
}

/** The steps that have no parent, with those below them. A parent always comes before its steps. */
function stepsOf(rows: readonly Row[]): Step[] {
  const top: Step[] = []
  const known = new Map<string, Step>()
  for (const row of rows) {
    const step: Step = { detail: row.at(3) ?? "", below: [] }
    const parent = known.get(row.at(1) ?? "")
    const among = parent === undefined ? top : parent.below
    among.push(step)
    known.set(row.at(0) ?? "", step)
  }
  return top
}

/**
 * A step as every engine gives it. Its table and its index stay in the label: SQLite writes the alias
 * of a table in place of its name, and quotes no name, so `SCAN a USING INDEX b` can be one table.
 */
function nodeOf({ detail, below }: Step, ids: { next: number }): PlanNode {
  const id = ids.next
  ids.next++
  return {
    id,
    label: detail,
    type: named.exec(detail)?.[0] ?? detail,
    relation: null,
    alias: null,
    index: null,
    subplan: null,
    startupCost: null,
    totalCost: null,
    estimatedRows: null,
    actualRows: null,
    loops: null,
    inclusiveMs: null,
    exclusiveMs: null,
    slowest: false,
    misestimate: null,
    // Its end, with the condition, is cut in a narrow panel.
    details: id === 0 ? [] : [{ name: "Step", value: detail }],
    children: below.map((step) => nodeOf(step, ids)),
  }
}

/** The answer as JSON, a row on each line, since SQLite gives a table and the plan is copied as JSON. */
function textOf(rows: readonly Row[]): string {
  const lines = rows.map((row) => {
    const numbers = ["id", "parent", "notused"].map(
      (name, index) => `"${name}": ${row.at(index) ?? "null"}`,
    )
    return `  {${numbers.join(", ")}, "detail": ${JSON.stringify(row.at(3) ?? "")}}`
  })
  return `[\n${lines.join(",\n")}\n]`
}
