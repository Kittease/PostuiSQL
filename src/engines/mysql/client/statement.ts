// Runs one statement to its end, or up to where its rows wait on the server.
import { cancelledError, type Dialect, type Notice, type Value } from "../../../core/index.ts"
import type { Statement } from "../../../sql/statements.ts"
import { MysqlError } from "../errors.ts"
import type { TextResult } from "./answers.ts"
import type { ColumnPacket } from "./packets.ts"
import { valuesFor } from "./parameters.ts"
import type { ServerPortal } from "./portal.ts"
import { mainResult, otherResults, toNotices } from "./results.ts"
import { mayWrite } from "./rules.ts"
import type { Execution, PreparedStatement, Session } from "./session.ts"
import { withTrueOrigins } from "./sources.ts"
import type { ReadOnlyGuard } from "./xa.ts"

/** What a session is doing, shared by all that use it. */
export class Activity {
  /** Whether the server was asked to stop the request that runs. */
  isStopping = false
  /** The portal that keeps the session, if any. */
  portal: ServerPortal | null = null
  /** How the SQL of the session is read. */
  readonly dialect: Dialect
  /** What keeps the session from writing, for a read-only target only. */
  readonly guard: ReadOnlyGuard | null

  constructor(dialect: Dialect, guard: ReadOnlyGuard | null) {
    this.dialect = dialect
    this.guard = guard
  }

  /** Throws when the request has to stop, before anything else is sent for it. */
  checkGoesOn(): void {
    if (this.isStopping) {
      throw cancelledError()
    }
  }
}

/** Rows that wait on the server. */
export interface Cursor {
  readonly id: number
  readonly columns: readonly ColumnPacket[]
}

/** A statement that ran. */
export interface StartedStatement {
  readonly results: readonly TextResult[]
  /** Null when the results have all the rows. */
  readonly cursor: Cursor | null
  readonly notices: readonly Notice[]
}

/**
 * How the rows of a statement come.
 *
 * - `written`: as the server writes them, which leaves out the last digits of a `FLOAT`.
 * - `exact`: in binary, so that each value can be found and written again.
 * - `waiting`: as `exact`, and those of a query wait on the server.
 */
export type RowsForm = "written" | "exact" | "waiting"

/** The statement cannot be prepared, which only matters when it has values. */
const notPreparable = 1295

/** `SELECT … INTO` gives no rows, so none can wait. The server says so before it runs. */
const withoutRows = 1323

/**
 * Runs a statement. Its values are always sent apart from its text. Throws a `RefusedError` before it
 * runs when they cannot be right. With a guard, the caller ends with `settle`.
 */
export async function startStatement(
  session: Session,
  activity: Activity,
  statement: Statement,
  values: readonly Value[],
  form: RowsForm,
): Promise<StartedStatement> {
  const { guard } = activity
  if (guard === null) {
    return send(session, activity, statement, values, form)
  }
  const notices = await guard.admit(statement)
  if (notices !== null) {
    return { results: [nothing], cursor: null, notices }
  }
  activity.checkGoesOn()
  try {
    return await send(session, activity, statement, values, form)
  } catch (error) {
    throw guard.explain(error, statement)
  }
}

/** The result of a command that the client did itself. */
const nothing: TextResult = { columns: [], rows: [], affectedRows: 0, warnings: 0, info: "" }

async function send(
  session: Session,
  activity: Activity,
  statement: Statement,
  values: readonly Value[],
  form: RowsForm,
): Promise<StartedStatement> {
  const isQuery = statement.kind === "select"
  const waits = form === "waiting" && isQuery
  const isExact = form !== "written" && (isQuery || /\breturning\b/i.test(statement.text))
  // A `?` without a value is found too, and one inside a string only costs a round trip.
  const isPlain = !isExact && values.length === 0 && !statement.text.includes("?")
  const { results, cursor, described } = isPlain
    ? { results: await session.query(statement.text), cursor: null, described: null }
    : await runPrepared(session, activity, statement.text, values, waits)
  const { warnings } = mainResult(results)
  // MySQL can end a statement that it was asked to stop as if nothing happened: `SLEEP` then gives 1.
  // A write that went to its end is done all the same, and saying otherwise would be false.
  if (activity.isStopping && !mayWrite(statement)) {
    if (cursor !== null) {
      session.forget(cursor.id)
    }
    throw cancelledError()
  }
  const notices = otherResults(results)
  if (warnings > 0) {
    notices.push(...(await readWarnings(session)))
  }
  const { dialect } = activity
  const found = await withTrueOrigins(session, statement, dialect, results, described)
  return { results: found, cursor, notices }
}

/** What a statement gave. `described` has its columns as they were before it ran, when it was prepared. */
interface SentStatement {
  readonly results: readonly TextResult[]
  readonly cursor: Cursor | null
  readonly described: readonly ColumnPacket[] | null
}

/** The statement is over: a request to stop that comes this late must not make it pass for stopped. */
async function readWarnings(session: Session): Promise<Notice[]> {
  try {
    const told = await session.query("SHOW WARNINGS")
    return toNotices(told[0]?.rows ?? [])
  } catch (error) {
    if (error instanceof MysqlError) {
      return []
    }
    throw error
  }
}

async function runPrepared(
  session: Session,
  activity: Activity,
  text: string,
  values: readonly Value[],
  waits: boolean,
): Promise<SentStatement> {
  let prepared: PreparedStatement
  try {
    prepared = await session.prepare(text)
  } catch (error) {
    if (values.length === 0 && error instanceof MysqlError && error.number === notPreparable) {
      activity.checkGoesOn()
      return { results: await session.query(text), cursor: null, described: null }
    }
    throw error
  }
  const { id, columns: described } = prepared
  let isWaiting = false
  try {
    const sent = await valuesFor(session, prepared, text, activity.dialect, values)
    // The server ignores a request to stop that comes between two commands.
    activity.checkGoesOn()
    const execution = await execute(session, activity, id, sent, waits)
    isWaiting = execution.isWaiting
    const { results } = execution
    const cursor = isWaiting ? { id, columns: mainResult(results).columns } : null
    return { results, cursor, described }
  } finally {
    if (!isWaiting) {
      session.forget(id)
    }
  }
}

async function execute(
  session: Session,
  activity: Activity,
  id: number,
  values: readonly Value[],
  waits: boolean,
): Promise<Execution> {
  try {
    return await session.execute(id, values, waits)
  } catch (error) {
    if (waits && error instanceof MysqlError && error.number === withoutRows) {
      activity.checkGoesOn()
      return session.execute(id, values, false)
    }
    throw error
  }
}
