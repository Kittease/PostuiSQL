// Writes the change queue in a SQLite file. All of it goes in one message to the process of the file,
// which runs it in one transaction: `src/db/apply.ts` would send the statements one by one.
import {
  type AppliedChange,
  type ApplyFailure,
  type ApplyResult,
  applyProblemOf,
  type Change,
  type ChangeCatalog,
  type ChangeStatement,
} from "../../core/change.ts"
import type { Connection, RequestOptions } from "../../core/connection.ts"
import { ConnectionError, RefusedError, ServerError } from "../../core/errors.ts"
import { conflictOf, describeRow, stoppedAt } from "../../db/apply.ts"
import { buildChangeSet, listedComparison, listedStatements } from "./changes.ts"
import type { ListResult, SqliteConnection } from "./connection.ts"
import type { ListedStatement } from "./database-file.ts"
import { sqliteDialect } from "./dialect.ts"
import { folded } from "./numbers.ts"
import { sqliteConnectionOf } from "./service.ts"

/**
 * Writes every change in one transaction, or none, as `DataService.apply` describes, with the
 * statements that `buildChangeSet` gives for the same changes and catalog.
 *
 * A file that stays locked by another program is an `ApplyFailure` without a change at fault. When
 * the process of the file is lost on the way, nobody knows whether the changes were written, and the
 * `ConnectionError` says so.
 */
export async function applyChanges(
  connection: Connection,
  changes: readonly Change[],
  catalog: ChangeCatalog,
  options: RequestOptions = {},
): Promise<ApplyResult> {
  if (connection.target.readOnly) {
    throw new RefusedError("This profile is read-only. Nothing was written.")
  }
  const { statements } = buildChangeSet(changes, catalog)
  if (statements.length === 0) {
    return { ok: true, applied: [] }
  }
  const file = sqliteConnectionOf(connection)
  const result = await send(file, listedStatements(statements, catalog), options)
  if (result.ok) {
    return { ok: true, applied: appliedBy(statements, result) }
  }
  const { failedAt, error, rowCount } = result
  const statement = failedAt === null ? undefined : statements[failedAt]
  if (error !== null) {
    return refusalOf(error, statement, changes)
  }
  if (statement === undefined) {
    // Not reached: without an error, a statement had another count of rows.
    throw new ConnectionError("protocol", "The process that reads the file gave no answer.")
  }
  return missedRow(file, statement, rowCount ?? 0, changes, catalog, options)
}

async function send(
  connection: SqliteConnection,
  statements: readonly ListedStatement[],
  options: RequestOptions,
): Promise<ListResult> {
  try {
    return await connection.executeAll(statements, options)
  } catch (error) {
    if (error instanceof ServerError && options.signal?.aborted !== true) {
      // Its time was over.
      return { ok: false, failedAt: null, error, rowCount: null }
    }
    throw error
  }
}

/** The rows as each statement left them: a later one can still change them, through a trigger. */
function appliedBy(
  statements: readonly ChangeStatement[],
  { results }: Extract<ListResult, { ok: true }>,
): readonly AppliedChange[] {
  const applied: AppliedChange[] = []
  for (const [index, { kind, changeIds }] of statements.entries()) {
    const result = results[index]
    const values = result?.rows[0]
    const row =
      kind === "delete" || result === undefined
        ? null
        : result.fields.map(({ name }, at) => ({ column: name, value: values?.[at] ?? null }))
    for (const changeId of changeIds) {
      applied.push({ changeId, row })
    }
  }
  return applied
}

/** @param statement the one that failed, or undefined for the start or the end of the transaction. */
function refusalOf(
  error: ServerError,
  statement: ChangeStatement | undefined,
  changes: readonly Change[],
): ApplyFailure {
  const { message } = error
  const problem = applyProblemOf(error)
  if (statement === undefined) {
    return { ok: false, changeId: null, problem, message, column: null, error }
  }
  // A trigger can fail on another table, whose column would mean nothing here.
  const here = folded(error.table ?? "") === folded(statement.relation.name)
  return stoppedAt(statement, changes, problem, here ? error.column : null, message, error)
}

/** Says why a statement did not write exactly one row. By now everything is undone. */
async function missedRow(
  connection: SqliteConnection,
  statement: ChangeStatement,
  rowCount: number,
  changes: readonly Change[],
  catalog: ChangeCatalog,
  options: RequestOptions,
): Promise<ApplyFailure> {
  const stopped = (message: string) => stoppedAt(statement, changes, "error", null, message)
  if (statement.kind === "insert") {
    const table = sqliteDialect.relationName(statement.relation)
    return stopped(
      `SQLite did not add a row to ${table}: a trigger, or a constraint with ON CONFLICT IGNORE, may be the cause. Nothing was written.`,
    )
  }
  const row = describeRow(statement, sqliteDialect)
  if (rowCount > 1) {
    return stopped(`${row} is not the only one with this key. Nothing was written.`)
  }
  const comparison = [listedComparison(statement, catalog)]
  const found = await send(connection, comparison, options).catch((error: unknown) => {
    throw error instanceof ConnectionError
      ? new ConnectionError(
          error.problem,
          "The process that reads the file stopped. Nothing was written. Apply the changes again.",
        )
      : error
  })
  if (!found.ok) {
    return stopped(
      `${row} changed since it was read, or no longer exists. What changed could not be read: ${found.error?.message ?? "SQLite gave no reason."} Nothing was written.`,
    )
  }
  return (
    conflictOf(statement, changes, found.results[0]?.rows[0], sqliteDialect) ??
    stopped(
      `${row} was left as it is: a trigger or a constraint with ON CONFLICT IGNORE may protect it, or an earlier change of the queue changed it. Nothing was written.`,
    )
  )
}
