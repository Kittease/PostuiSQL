// Writes the change queue in one transaction, or tells which change could not be written and why.
import {
  type AppliedChange,
  type ApplyFailure,
  type ApplyResult,
  applyProblemOf,
  type Change,
  type ChangeCatalog,
  type ChangeStatement,
} from "../core/change.ts"
import type { Connection, RequestOptions, Transaction } from "../core/connection.ts"
import type { Dialect } from "../core/dialect.ts"
import type { Engine } from "../core/engine.ts"
import { ConnectionError, RefusedError, ServerError } from "../core/errors.ts"
import type { Row } from "../core/result.ts"

/**
 * Writes every change in one transaction, or none, as `DataService.apply` describes.
 *
 * It runs the statements that `Engine.buildChanges` gives for the same changes and catalog, so the
 * user can review them before. Each must write exactly one row. The rows in the result are as the
 * server returned them: a later statement of the queue can still change them, through a trigger.
 *
 * A change without anything to write is not in the result. When the connection is lost during
 * `COMMIT`, nobody knows whether the changes were written, and the `ConnectionError` says so.
 *
 * @param engine that of the connection.
 */
export async function applyChanges(
  connection: Connection,
  changes: readonly Change[],
  catalog: ChangeCatalog,
  engine: Engine,
  options: RequestOptions = {},
): Promise<ApplyResult> {
  if (connection.target.readOnly) {
    throw new RefusedError("This profile is read-only. Nothing was written.")
  }
  const { statements } = engine.buildChanges(changes, catalog)
  if (statements.length === 0) {
    return { ok: true, applied: [] }
  }
  let committing = false
  try {
    const applied = await connection.transaction(
      async (transaction) => {
        const done: AppliedChange[] = []
        for (const statement of statements) {
          const row = await runStatement(transaction, statement, changes, catalog, engine, options)
          for (const changeId of statement.changeIds) {
            done.push({ changeId, row })
          }
        }
        committing = true
        return done
      },
      { signal: options.signal },
    )
    return { ok: true, applied }
  } catch (error) {
    if (error instanceof FailedChange) {
      return error.failure
    }
    if (error instanceof ConnectionError && committing) {
      throw new ConnectionError(
        error.problem,
        "The connection was lost while the changes were being committed: they may have been written. Refresh the rows before you apply them again.",
      )
    }
    if (error instanceof ServerError && options.signal?.aborted !== true) {
      // `BEGIN` or `COMMIT` failed, which a constraint checked at the end can do.
      const { message, column } = error
      const problem = applyProblemOf(error)
      return { ok: false, changeId: null, problem, message, column, error }
    }
    throw error
  }
}

/** Leaves the transaction, which is then rolled back, with what to report. */
class FailedChange extends Error {
  readonly failure: ApplyFailure

  constructor(failure: ApplyFailure) {
    super(failure.message)
    this.name = "FailedChange"
    this.failure = failure
  }
}

/** Writes one row and returns it, or null when it is deleted. Throws a `FailedChange`. */
async function runStatement(
  transaction: Transaction,
  statement: ChangeStatement,
  changes: readonly Change[],
  catalog: ChangeCatalog,
  engine: Engine,
  options: RequestOptions,
): Promise<AppliedChange["row"]> {
  const { kind, relation, sql, params, paramColumns } = statement
  try {
    const { fields, rows, rowCount } = await transaction.execute(sql, params, options)
    if (rowCount !== 1) {
      throw rowCount === 0 && kind !== "insert"
        ? await explainNoRow(transaction, statement, changes, catalog, engine, options)
        : wrongCount(statement, changes, engine)
    }
    if (kind === "delete") {
      return null
    }
    const [row] = rows
    return fields.map(({ name }, index) => ({ column: name, value: row?.[index] ?? null }))
  } catch (error) {
    if (error instanceof ServerError && options.signal?.aborted !== true) {
      // A trigger can fail on another table, whose column would mean nothing here.
      const here = error.schema === relation.schema && error.table === relation.name
      const column = here ? error.column : null
      const changeId = changeAbout(statement, column, changes)
      const problem = applyProblemOf(error)
      throw new FailedChange({
        ok: false,
        changeId,
        problem,
        message: error.message,
        column,
        error,
      })
    }
    if (error instanceof RefusedError) {
      // The value was checked before it was sent. The user knows the column, not the parameter.
      const [prefix = "", number = "0"] = /^\$(\d+): /.exec(error.message) ?? []
      const column = Number(number) > 0 ? (paramColumns[Number(number) - 1] ?? null) : null
      const reason = error.message.slice(prefix.length)
      throw new FailedChange({
        ok: false,
        changeId: changeAbout(statement, column, changes),
        problem: "constraint",
        message: column === null ? reason : `${column}: ${reason}`,
        column,
        error: null,
      })
    }
    throw error
  }
}

/** Looks at the row an update or a delete did not find, to say what changed in it. */
async function explainNoRow(
  transaction: Transaction,
  statement: ChangeStatement,
  changes: readonly Change[],
  catalog: ChangeCatalog,
  engine: Engine,
  options: RequestOptions,
): Promise<FailedChange> {
  const { sql, params } = engine.buildComparison(statement, catalog)
  const { rows } = await transaction.execute(sql, params, options)
  return new FailedChange(
    conflictOf(statement, changes, rows[0], engine.dialect) ??
      stoppedAt(
        statement,
        changes,
        "error",
        null,
        `${describeRow(statement, engine.dialect)} was left as it is by the server: a trigger, a rule or a row security policy may protect it. Nothing was written.`,
      ),
  )
}

/**
 * Names the row that an update or a delete did not find, and says what changed in it. Gives null when
 * nothing did.
 *
 * @param same the row of `Engine.buildComparison`, or undefined when it gave none.
 */
export function conflictOf(
  statement: ChangeStatement,
  changes: readonly Change[],
  same: Row | undefined,
  dialect: Dialect,
): ApplyFailure | null {
  const row = describeRow(statement, dialect)
  if (same === undefined) {
    return stoppedAt(
      statement,
      changes,
      "conflict",
      null,
      `${row} no longer exists. Nothing was written. Discard this change to apply the others.`,
    )
  }
  const changed = statement.original.filter((_, index) => same[index] !== "t")
  const [first] = changed
  if (first === undefined) {
    return null
  }
  const names = changed.map(({ column }) => column).join(", ")
  return stoppedAt(
    statement,
    changes,
    "conflict",
    first.column,
    `${row} changed since it was read (${names}). Nothing was written. Drop this change, refresh the rows, then make it again.`,
  )
}

/** For an insert that added no row, or a statement that wrote several. */
function wrongCount(
  statement: ChangeStatement,
  changes: readonly Change[],
  engine: Engine,
): FailedChange {
  const message =
    statement.kind === "insert"
      ? `The server did not add exactly one row to ${engine.dialect.relationName(statement.relation)}: a trigger or a rule may be the cause. Nothing was written.`
      : `${describeRow(statement, engine.dialect)} is not the only one with this key: tables that inherit from it may have others. Nothing was written.`
  return new FailedChange(stoppedAt(statement, changes, "error", null, message))
}

/** What to report of a statement that stopped the queue. */
export function stoppedAt(
  statement: ChangeStatement,
  changes: readonly Change[],
  problem: ApplyFailure["problem"],
  column: string | null,
  message: string,
  error: ServerError | null = null,
): ApplyFailure {
  const changeId = changeAbout(statement, column, changes)
  return { ok: false, changeId, problem, message, column, error }
}

/** Names the row of an update or of a delete, at the start of a sentence. */
export function describeRow({ relation, key }: ChangeStatement, dialect: Dialect): string {
  const values = key.map(({ column, value }) => `${column} ${value ?? "NULL"}`).join(", ")
  return `The row of ${dialect.relationName(relation)} with ${values}`
}

/** Among the changes a statement writes, the last one about `column`, or else the last one. */
function changeAbout(
  { changeIds }: ChangeStatement,
  column: string | null,
  changes: readonly Change[],
): string | null {
  let found = changeIds.at(-1) ?? null
  for (const change of changes) {
    if (column !== null && changeIds.includes(change.id) && columnsOf(change).includes(column)) {
      found = change.id
    }
  }
  return found
}

function columnsOf(change: Change): readonly string[] {
  switch (change.kind) {
    case "insert":
      return change.values.map(({ column }) => column)
    case "update":
      return change.edits.map(({ column }) => column)
    case "delete":
      return change.original.map(({ column }) => column)
  }
}
