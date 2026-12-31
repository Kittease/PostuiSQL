// Asks the server for the plan of a statement, and undoes what measuring it changed.
import type { Connection, Dialect, ResultSet, Value } from "../core/index.ts"
import { explainCommands, PlanFormatError, parseExplain, type QueryPlan } from "./explain.ts"

/** How to read a plan. */
export interface ReadPlanOptions {
  /** Runs the statement to measure it, then undoes it, instead of only planning it. */
  readonly analyze: boolean
  /** The values of `$1`, `$2`... The plan is the one for these values. */
  readonly params?: readonly Value[]
  /** Aborting it cancels the statement. The transaction of the user stays open. */
  readonly signal?: AbortSignal | undefined
}

/** A plan as the server sent it, and what was read in it. */
export interface ReadPlan {
  /** The JSON of the server, unchanged. */
  readonly text: string
  /** One for each query: a rewrite rule can make several of a statement, or none. */
  readonly plans: readonly QueryPlan[]
}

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
 * the server refuses it, and with a `PlanFormatError` when its answer cannot be read. The statement
 * is at the end of the text that is sent: `positionInStatement` gives the place of an error in it.
 */
export async function readPlan(
  connection: Connection,
  sql: string,
  { analyze, params = [], signal }: ReadPlanOptions,
  dialect: Dialect,
): Promise<ReadPlan> {
  const { transactionState } = connection
  const { before, explain, after } = explainCommands(sql, { analyze, transactionState }, dialect)
  if (before === null || after === null) {
    return planIn(await connection.execute(explain, params, { signal }))
  }
  if (transactionState === "idle") {
    return planIn(await measure(connection, explain, params, signal))
  }
  // Without the signal: cancelling this one would break the transaction of the user.
  await connection.query(before)
  let result: ResultSet
  try {
    result = await connection.execute(explain, params, { signal })
  } catch (error) {
    // The first error is the one that matters, even when the connection was lost.
    await connection.query(after).catch(() => {})
    throw error
  }
  await connection.query(after)
  return planIn(result)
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

function planIn({ rows }: ResultSet): ReadPlan {
  const text = rows.at(0)?.at(0) ?? null
  if (text === null) throw new PlanFormatError("it is empty")
  return { text, plans: parseExplain(text) }
}

/**
 * Turns the position of an error of `readPlan` into the one in the statement: both are in characters,
 * counted from 1. Null when the error is not in the statement.
 */
export function positionInStatement(
  sql: string,
  position: number,
  analyze: boolean,
  dialect: Dialect,
): number | null {
  const { explain } = explainCommands(sql, { analyze, transactionState: "idle" }, dialect)
  const before = [...explain].length - [...sql].length
  return position > before ? position - before : null
}
