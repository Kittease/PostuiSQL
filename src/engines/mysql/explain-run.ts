// What asking for a plan has in common on MySQL and MariaDB: which statements have one, and how what
// it changed is undone.
import type { Connection, Transaction } from "../../core/connection.ts"
import type { Dialect, StatementKind } from "../../core/dialect.ts"
import { RefusedError, ServerError } from "../../core/errors.ts"
import type { ReadPlan, ReadPlanOptions } from "../../core/plan.ts"
import { type Statement, splitStatements } from "../../sql/statements.ts"
import { verbOf } from "./client/rules.ts"

/** The statements that have a plan. */
export type PlannedKind = Extract<StatementKind, "select" | "insert" | "update" | "delete">

/** What a plan is asked for. */
export interface Explained {
  readonly kind: PlannedKind
  readonly text: string
}

/** What asks the server, in a transaction or in that of the user. */
export type Ask = (session: Pick<Transaction, "execute">, explained: Explained) => Promise<ReadPlan>

/** Leaves a transaction with what was read in it, so that it is rolled back. */
class Read extends Error {
  readonly value: ReadPlan

  constructor(value: ReadPlan) {
    super("The plan was read.")
    this.name = "Read"
    this.value = value
  }
}

const savepoint = "postuisql_explain"

/**
 * Asks for the plan of one statement, and undoes what it changed.
 *
 * Both servers run some sub-queries to plan a statement, and the functions in them: a plan can write,
 * even without `analyze`. So what only reads goes in a transaction that refuses every write, and the
 * rest in one that is rolled back. In a transaction of the user, it is rolled back to a savepoint.
 * Nothing can undo what a function writes to a table without transactions, such as one of MyISAM: it
 * is refused in the first case only.
 *
 * Rejects with a `RefusedError` when `sql` is not one statement that has a plan, and for `analyze`
 * when it writes. Rejects with a `ServerError` when the server refuses it. It never says where.
 */
export async function explainWith(
  connection: Connection,
  sql: string,
  { analyze, signal }: ReadPlanOptions,
  dialect: Dialect,
  ask: Ask,
): Promise<ReadPlan> {
  const statement = statementOf(sql, dialect)
  const { kind, text, writes } = statement
  if (kind !== "select" && kind !== "insert" && kind !== "update" && kind !== "delete") {
    throw new RefusedError(
      "This statement has no plan. Only the ones that read or change rows have one.",
    )
  }
  if (analyze && writes) {
    throw new RefusedError(
      "Only statements that read can be measured here, and this one writes. Ask for its plan only.",
    )
  }
  const explained: Explained = { kind, text }
  try {
    return connection.transactionState === "idle"
      ? await apart(connection, !writes, signal, (session) => ask(session, explained))
      : await inside(connection, () => ask(connection, explained))
  } catch (error) {
    if (error instanceof ServerError && error.problem === "read-only") {
      throw readOnlyError(writes)
    }
    throw error
  }
}

/** The only statement of a text, or a `RefusedError` that says why it cannot be explained. */
function statementOf(sql: string, dialect: Dialect): Statement {
  const statements = splitStatements(sql, dialect)
  const statement = statements.at(0)
  if (statement === undefined) {
    throw new RefusedError("There is no statement to explain. Write one, then try again.")
  }
  if (statements.length > 1) {
    throw new RefusedError("Only one statement can be explained at a time. Select one of them.")
  }
  const verb = verbOf(statement)
  // `ANALYZE SELECT` is how MariaDB measures a statement.
  if (verb === "EXPLAIN" || verb === "ANALYZE") {
    throw new RefusedError(`This statement is an ${verb} already. Remove that word, or run it.`)
  }
  return statement
}

/** Why the server did not plan a statement: these servers refuse even the plan of a write. */
function readOnlyError(writes: boolean): RefusedError {
  return new RefusedError(
    writes
      ? "The server does not plan a statement that writes while nothing can be written. Try again outside of a read-only transaction or profile."
      : "This statement calls a function that writes, which the server can run even to plan the statement. Nothing was written.",
  )
}

/** Runs `work` in a transaction of its own, which is always rolled back. */
async function apart(
  connection: Connection,
  readOnly: boolean,
  signal: AbortSignal | undefined,
  work: (transaction: Transaction) => Promise<ReadPlan>,
): Promise<ReadPlan> {
  const options = signal === undefined ? { readOnly } : { readOnly, signal }
  try {
    return await connection.transaction<ReadPlan>(async (transaction) => {
      throw new Read(await work(transaction))
    }, options)
  } catch (error) {
    if (error instanceof Read) {
      return error.value
    }
    throw error
  }
}

/** Runs `work` in the transaction of the user, which stays open with what was done before. */
async function inside(connection: Connection, work: () => Promise<ReadPlan>): Promise<ReadPlan> {
  // Without the signal: a request to stop that comes late would reach what undoes the changes.
  await connection.query(`SAVEPOINT ${savepoint}`)
  let plan: ReadPlan
  try {
    plan = await work()
  } catch (error) {
    // The first error is the one that matters. A deadlock ends the transaction and its savepoints.
    await undo(connection).catch(() => {})
    throw error
  }
  await undo(connection)
  return plan
}

async function undo(connection: Connection): Promise<void> {
  await connection.query(`ROLLBACK TO SAVEPOINT ${savepoint}; RELEASE SAVEPOINT ${savepoint}`)
}
