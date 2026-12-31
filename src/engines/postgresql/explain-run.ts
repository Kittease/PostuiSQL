// Asks a server of PostgreSQL for the plan of a statement, and undoes what measuring it changed.
import {
  type Connection,
  PgError,
  type ReadPlan,
  type ReadPlanOptions,
  type ResultSet,
  type Value,
} from "../../core/index.ts"
import type * as shared from "../../core/plan.ts"
import { placedAt } from "../../pg/results.ts"
import {
  explainCommands,
  PlanFormatError,
  type PlanNode,
  parseExplain,
  type QueryPlan,
} from "./explain.ts"

/** Leaves a transaction with the result of its only statement, so that it is rolled back. */
class Measured extends Error {
  readonly result: ResultSet

  constructor(result: ResultSet) {
    super("The statement was measured.")
    this.name = "Measured"
    this.result = result
  }
}

/**
 * Reads the plan of one statement.
 *
 * With `analyze` the statement runs, and all it changed is undone, whether it worked, failed or was
 * cancelled. In a transaction that the user opened, the changes made before stay. What Postgres
 * never undoes, such as the values taken from a sequence, stays too.
 *
 * Rejects with a `RefusedError` when `sql` is not one statement to explain, with a `PgError` when
 * the server refuses it, whose position is the one in `sql`, and with a `PlanFormatError` when its
 * answer cannot be read.
 */
export async function readPlan(
  connection: Connection,
  sql: string,
  { analyze, params = [], signal }: ReadPlanOptions,
): Promise<ReadPlan> {
  try {
    return planIn(await explain(connection, sql, analyze, params, signal), analyze)
  } catch (error) {
    // The statement is at the end of the text that was sent.
    if (error instanceof PgError && error.position !== null) {
      throw placedAt(error, positionInStatement(sql, error.position, analyze))
    }
    throw error
  }
}

/** Sends the commands that explain a statement, and gives the answer of the server. */
async function explain(
  connection: Connection,
  sql: string,
  analyze: boolean,
  params: readonly Value[],
  signal: AbortSignal | undefined,
): Promise<ResultSet> {
  const { transactionState } = connection
  const commands = explainCommands(sql, { analyze, transactionState })
  const { before, after } = commands
  if (before === null || after === null) {
    return connection.execute(commands.explain, params, { signal })
  }
  if (transactionState === "idle") {
    return measure(connection, commands.explain, params, signal)
  }
  // Without the signal: cancelling this one would break the transaction of the user.
  await connection.query(before)
  let result: ResultSet
  try {
    result = await connection.execute(commands.explain, params, { signal })
  } catch (error) {
    // The first error is the one that matters, even when the connection was lost.
    await connection.query(after).catch(() => {})
    throw error
  }
  await connection.query(after)
  return result
}

/**
 * Runs a statement in a transaction of its own that is always rolled back. `transaction` does what
 * the `BEGIN` and `ROLLBACK` of `explainCommands` would, and lets no other request in between.
 */
async function measure(
  connection: Connection,
  explain: string,
  params: readonly Value[],
  signal: AbortSignal | undefined,
): Promise<ResultSet> {
  try {
    return await connection.transaction<ResultSet>(
      async (transaction) => {
        throw new Measured(await transaction.execute(explain, params, { signal }))
      },
      { signal },
    )
  } catch (error) {
    if (error instanceof Measured) return error.result
    throw error
  }
}

function planIn({ rows }: ResultSet, analyze: boolean): ReadPlan {
  const text = rows.at(0)?.at(0) ?? null
  if (text === null) throw new PlanFormatError("it is empty")
  return { text, plans: parseExplain(text).map((plan) => sharedPlan(plan, analyze)) }
}

/** A plan as every engine gives it. */
function sharedPlan(plan: QueryPlan, analyze: boolean): shared.QueryPlan {
  return {
    root: sharedNode(plan.root),
    // The server always tells it when it measures.
    planningMs: plan.planningMs ?? (analyze ? 0 : null),
    executionMs: plan.executionMs,
    details: plan.details,
  }
}

/** Written in full: a value that can be null is not stored like one that cannot. */
function sharedNode(node: PlanNode): shared.PlanNode {
  return {
    id: node.id,
    label: node.label,
    type: node.type,
    relation: node.relation,
    alias: node.alias,
    index: node.index,
    subplan: node.subplan,
    startupCost: node.startupCost,
    totalCost: node.totalCost,
    estimatedRows: node.estimatedRows,
    actualRows: node.actualRows,
    loops: node.loops,
    inclusiveMs: node.inclusiveMs,
    exclusiveMs: node.exclusiveMs,
    slowest: node.slowest,
    misestimate: node.misestimate,
    details: node.details,
    children: node.children.map(sharedNode),
  }
}

/**
 * Turns a position in the text that `readPlan` sends into the one in the statement: both are in
 * characters, counted from 1. Null when the error is not in the statement.
 */
export function positionInStatement(
  sql: string,
  position: number,
  analyze: boolean,
): number | null {
  const { explain } = explainCommands(sql, { analyze, transactionState: "idle" })
  const before = [...explain].length - [...sql].length
  return position > before ? position - before : null
}
