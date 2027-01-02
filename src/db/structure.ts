// Runs the SQL that changes a table, and says what stays when it stops. The engine wrote the SQL.
import type { Connection } from "../core/connection.ts"
import {
  ConnectionError,
  cancelledError,
  isCancelled,
  RefusedError,
  ServerError,
} from "../core/errors.ts"
import type { ResultSet, Row } from "../core/result.ts"
import {
  type StructureOptions,
  type StructurePlan,
  type StructureResult,
  uncertainStructure,
} from "../core/structure.ts"

/** How far a plan is. */
interface Progress {
  /** The place of the statement that runs, or null for none. */
  statement: number | null
  /** How many statements that change something are done. */
  done: number
  /** Whether what was sent last changes the table for good: if no answer comes, nobody knows. */
  unsure: boolean
}

/** Runs one statement, and gives its result. */
type Send = (sql: string) => Promise<ResultSet>

/**
 * Runs a plan as `DataService.changeStructure` describes. Each text is sent as a single statement: the
 * server refuses one that hides another.
 */
export async function changeStructure(
  connection: Connection,
  plan: StructurePlan,
  { signal }: StructureOptions = {},
): Promise<StructureResult> {
  if (connection.target.readOnly) {
    throw new RefusedError("This profile is read-only. Nothing was changed.")
  }
  if (connection.transactionState !== "failed") {
    // Until our turn comes, a transaction that we opened to read would pass for one of the user.
    await connection.query("SELECT 1", { signal })
  }
  if (connection.transactionState !== "idle") {
    // Some servers would commit it.
    throw new RefusedError(
      "A transaction is open. Run COMMIT or ROLLBACK before you change a table.",
    )
  }
  const progress: Progress = { statement: null, done: 0, unsure: false }
  const send: Send = (sql) => connection.execute(sql, [], { signal })
  let problem: unknown = null
  try {
    for (const sql of plan.before) {
      await send(sql)
    }
    if (plan.transaction) {
      await connection.transaction(
        async (transaction) => {
          await runStatements((sql) => transaction.execute(sql, [], { signal }), plan, progress)
          if (signal?.aborted) {
            throw cancelledError()
          }
          progress.unsure = true
        },
        { signal },
      )
    } else {
      await runStatements(send, plan, progress)
    }
  } catch (error) {
    problem = error
  }
  if (problem instanceof ConnectionError) {
    if (!isEnded(problem)) {
      // The server could not be asked to stop, and may work for long. Asked now and together, the
      // settings are put back once it is done, before anything else runs.
      for (const sql of plan.after) {
        connection.execute(sql, []).catch(() => {})
      }
    }
    throw lostError(problem, plan, progress)
  }
  const warning = await putBack(connection, plan)
  return problem === null
    ? { ok: true, warning }
    : failureOf(problem, plan, progress, warning, signal?.aborted === true)
}

async function runStatements(send: Send, plan: StructurePlan, progress: Progress): Promise<void> {
  const { statements, check, unchanged, transaction } = plan
  if (unchanged !== null && (await send(unchanged.sql)).rows[0]?.at(-1) !== unchanged.text) {
    throw new RefusedError(
      "The table was changed by someone else since it was read. Read its structure again, then start again.",
    )
  }
  const before = check === null ? [] : (await send(check)).rows
  let index = 0
  for (const { sql, changes } of statements) {
    progress.statement = index++
    progress.unsure = changes && !transaction
    await send(sql)
    progress.unsure = false
    progress.done += changes ? 1 : 0
  }
  progress.statement = null
  const count = check === null ? 0 : countNew(before, (await send(check)).rows)
  if (count > 0) {
    throw new RefusedError(
      count === 1 ? "1 row breaks a constraint." : `${count} rows break a constraint.`,
    )
  }
}

/** How many rows are in `after` and were not in `before`. Equal rows are counted one by one. */
function countNew(before: readonly Row[], after: readonly Row[]): number {
  const known = new Map<string, number>()
  for (const row of before) {
    const text = JSON.stringify(row)
    known.set(text, (known.get(text) ?? 0) + 1)
  }
  let count = 0
  for (const row of after) {
    const text = JSON.stringify(row)
    const left = known.get(text) ?? 0
    known.set(text, left - 1)
    count += left > 0 ? 0 : 1
  }
  return count
}

/**
 * Puts the settings of the session back, whatever happened and even when one of them fails. Never
 * rejects: gives a sentence when it could not, or null. A session that is gone took them with it.
 */
async function putBack(connection: Connection, { after }: StructurePlan): Promise<string | null> {
  let warning: string | null = null
  for (const sql of after) {
    try {
      await connection.execute(sql, [])
    } catch (error) {
      if (!(error instanceof ConnectionError)) {
        warning ??= `The settings of the session could not be put back: ${sentence(error)} Connect again before you go on.`
      }
    }
  }
  return warning
}

/** Whether the session no longer exists, nor its settings. */
function isEnded({ problem }: ConnectionError): boolean {
  return problem === "lost" || problem === "closed" || problem === "protocol"
}

const untouched = "Nothing was changed."

/** What stays of a plan that stopped. */
function stays({ statements, transaction }: StructurePlan, { done }: Progress): string {
  if (transaction || done === 0) {
    return untouched
  }
  const total = statements.filter(({ changes }) => changes).length
  return done === 1
    ? `1 statement of ${total} had run, and what it changed stays.`
    : `${done} statements of ${total} had run, and what they changed stays.`
}

/** The error of a connection that is lost, or that could not stop a statement. */
function lostError(
  error: ConnectionError,
  plan: StructurePlan,
  progress: Progress,
): ConnectionError {
  const { unsure, done } = progress
  const lost = unsure ? uncertainStructure : "The connection was lost."
  const running = unsure
    ? " The table may still be changed: read its structure again before you try again."
    : ""
  const reason = isEnded(error) ? lost : sentence(error) + running
  const isKnown = !unsure || (done > 0 && !plan.transaction)
  return new ConnectionError(error.problem, isKnown ? `${reason} ${stays(plan, progress)}` : reason)
}

/** What to report of a plan that stopped. Throws the error of a cancel that undid everything. */
function failureOf(
  error: unknown,
  plan: StructurePlan,
  progress: Progress,
  warning: string | null,
  isAborted: boolean,
): StructureResult {
  const kept = plan.transaction ? 0 : progress.done
  const isStopped = isAborted && isCancelled(error)
  const isExpected = error instanceof ServerError || error instanceof RefusedError
  if ((isStopped || !isExpected) && kept === 0 && warning === null) {
    throw error
  }
  const message = messageOf(error, plan, progress, isStopped)
  return {
    ok: false,
    message: warning === null ? message : `${message} ${warning}`,
    statement: progress.statement,
    kept,
    error: error instanceof ServerError && !isStopped ? error : null,
  }
}

/** Why a plan stopped, and what stays of it. */
function messageOf(
  error: unknown,
  plan: StructurePlan,
  progress: Progress,
  isStopped: boolean,
): string {
  const stay = stays(plan, progress)
  if (isStopped) {
    return `Cancelled. ${stay}`
  }
  const inUse = plan.inUse ?? null
  if (inUse === null || !(error instanceof ServerError && error.problem === "locked")) {
    return `${sentence(error)} ${stay}`
  }
  return stay === untouched ? `${inUse} Nothing was changed: try again later.` : `${inUse} ${stay}`
}

/** The message of an error, with a period when it has no end of its own. */
function sentence(error: unknown): string {
  const said = error instanceof Error ? error.message.trim() : String(error)
  return /[.!?]$/.test(said) ? said : `${said}.`
}
