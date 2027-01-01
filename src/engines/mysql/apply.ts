// Writes the change queue on MySQL and MariaDB. `src/db/apply.ts` cannot: it counts on `RETURNING`,
// and on a server that undoes everything. Here a table can keep what was written in it, and the
// result then says exactly what stays.
import {
  type AppliedChange,
  type ApplyFailure,
  type ApplyOptions,
  type ApplyResult,
  applyProblemOf,
  type CatalogService,
  type Change,
  type ChangeCatalog,
  type ChangeStatement,
  type Connection,
  ConnectionError,
  isCancelled,
  type Notice,
  RefusedError,
  type RequestOptions,
  ServerError,
  type Transaction,
} from "../../core/index.ts"
import { conflictOf, describeRow, refusedValue, stoppedAt } from "../../db/apply.ts"
import { type ChangeSql, findRelation, keyAfter, storageWithoutRollback } from "./create-changes.ts"
import { MysqlError } from "./errors.ts"

const nothingWritten = "Nothing was written."

/** The warning that follows a `ROLLBACK` that left something behind. */
const notRolledBack = "1196"

/**
 * The warnings of a server that is not strict, which writes another value than the one it was given:
 * NULL made into a default, a number out of range, a text cut, a date or a number that is not one.
 */
const alteredValue: ReadonlySet<string> = new Set(["1048", "1264", "1265", "1292", "1366", "1406"])

/** MariaDB says it of a row that another session wrote after the transaction read its first one. */
const changedMeanwhile = 1020

/** MySQL says it with GTIDs, when a transaction wrote in tables that can undo a change and others. */
const mixedStorages = 1785

/** Leaves the transaction, which is then rolled back, with what to report. */
class FailedChange extends Error {
  readonly failure: ApplyFailure

  constructor(failure: ApplyFailure) {
    super(failure.message)
    this.name = "FailedChange"
    this.failure = failure
  }
}

/** The changes that are written, and where the writing is. */
interface Progress {
  readonly done: AppliedChange[]
  /** Those of `done` that a rollback does not undo. */
  readonly kept: AppliedChange[]
  /** What runs now and cannot be undone: nobody knows what it did when the connection is lost. */
  unsure: "nothing" | "statement" | "commit"
}

/** Writes a queue, as `DataService.apply` does. */
export type Apply = (
  connection: Connection,
  changes: readonly Change[],
  options?: ApplyOptions,
) => Promise<ApplyResult>

/**
 * Creates `DataService.apply` of an engine.
 *
 * It writes every change in one transaction, or none, with the statements of `buildChangeSet`. Those
 * of the tables that cannot undo a change come last, once the rest is accepted and their rows are
 * known to be there as they were read. What stays all the same is in `ApplyFailure.written`.
 *
 * @param service tells the columns, the keys and the storage of the tables that change.
 */
export function createApply(changeSql: ChangeSql, service: CatalogService): Apply {
  return async (connection, changes, options = {}) => {
    const { catalog, signal, timeoutMs } = options
    if (connection.target.readOnly) {
      throw new RefusedError(`This profile is read-only. ${nothingWritten}`)
    }
    if (catalog !== undefined) {
      return applyChanges(connection, changes, catalog, changeSql, { signal, timeoutMs })
    }
    const { relations, foreignKeys } = await service.snapshot(connection)
    const read = { relations, foreignKeys }
    return applyChanges(connection, changes, read, changeSql, { signal, timeoutMs })
  }
}

async function applyChanges(
  connection: Connection,
  changes: readonly Change[],
  catalog: ChangeCatalog,
  changeSql: ChangeSql,
  options: RequestOptions,
): Promise<ApplyResult> {
  const { statements } = changeSql.buildChangeSet(changes, catalog)
  if (statements.length === 0) {
    return { ok: true, applied: [] }
  }
  const progress: Progress = { done: [], kept: [], unsure: "nothing" }
  const queue: Queue = { statements, changes, catalog, changeSql, options }
  try {
    await connection.transaction(
      async (transaction) => {
        await writeAll(transaction, queue, progress)
        progress.unsure = "commit"
      },
      { signal: options.signal },
    )
    return { ok: true, applied: progress.done }
  } catch (error) {
    return await explainFailure(connection, queue, progress, error)
  }
}

/** What is written, and with what. */
interface Queue {
  /** Those of the tables that cannot undo a change are the last ones. */
  readonly statements: readonly ChangeStatement[]
  readonly changes: readonly Change[]
  readonly catalog: ChangeCatalog
  readonly changeSql: ChangeSql
  readonly options: RequestOptions
}

async function writeAll(transaction: Transaction, queue: Queue, progress: Progress): Promise<void> {
  const { statements, catalog } = queue
  const isKept = ({ relation }: ChangeStatement) =>
    storageWithoutRollback(relation, catalog) !== null
  const firstKept = statements.findIndex(isKept)
  for (const [index, statement] of statements.entries()) {
    if (index === firstKept) {
      // From here on, a conflict would come too late to undo what is before it.
      for (const later of statements.slice(index)) {
        if (later.kind !== "insert") {
          await checkRow(transaction, later, queue)
        }
      }
    }
    await writeOne(transaction, statement, queue, progress, isKept(statement))
  }
}

/** Runs one statement and notes the row that it gives. Throws a `FailedChange`. */
async function writeOne(
  transaction: Transaction,
  statement: ChangeStatement,
  queue: Queue,
  progress: Progress,
  isKept: boolean,
): Promise<void> {
  const { changes, options, changeSql } = queue
  const { kind, sql, params, changeIds } = statement
  await explained(statement, queue, async () => {
    const isNumbered = kind === "insert" && takesNumber(statement, queue)
    if (isNumbered) {
      // A trigger can choose the number: the last one would then be that of an earlier row.
      await transaction.execute("SELECT LAST_INSERT_ID(0)", [], options)
    }
    progress.unsure = isKept ? "statement" : "nothing"
    const { rowCount, notices } = await transaction.execute(sql, params, options)
    progress.unsure = "nothing"
    if (rowCount === 0 && kind !== "insert") {
      await checkRow(transaction, statement, queue)
    }
    if (rowCount !== 1) {
      const table = changeSql.dialect.relationName(statement.relation)
      const message =
        kind === "insert"
          ? `The server did not add exactly one row to ${table}. ${nothingWritten}`
          : rowCount === 0
            ? `${describeRow(statement, changeSql.dialect)} was not found with the values that were read. ${nothingWritten} Refresh the rows, then make this change again.`
            : `${describeRow(statement, changeSql.dialect)} is not the only one with this key. ${nothingWritten}`
      throw new FailedChange(stoppedAt(statement, changes, "error", null, message))
    }
    // Noted before the row is read, which can fail: it is written by now.
    const first = progress.done.length
    const note = (row: AppliedChange["row"]) => {
      const written = changeIds.map((changeId): AppliedChange => ({ changeId, row }))
      progress.done.splice(first, changeIds.length, ...written)
      if (isKept) {
        progress.kept.splice(progress.kept.length, 0, ...written)
      }
    }
    if (kind === "delete") {
      note(null)
      return
    }
    let row: AppliedChange["row"] = []
    try {
      row = await readAgain(transaction, statement, queue, isNumbered)
    } finally {
      note(row)
    }
    const altered = notices.find(isAltered)
    if (altered !== undefined) {
      const column = columnIn(altered.message, statement.paramColumns)
      const message = `The server would write another value than the one it was given: ${altered.message}. ${nothingWritten}`
      throw new FailedChange(stoppedAt(statement, changes, "constraint", column, message))
    }
  })
}

/** Whether a notice says that the server wrote another value than the one it was given. */
export function isAltered({ severity, code }: Notice): boolean {
  return severity === "WARNING" && alteredValue.has(code)
}

/** Whether the server may give its number to the row of an insert. */
function takesNumber(
  { relation, changeIds }: ChangeStatement,
  { changes, catalog }: Queue,
): boolean {
  const numbered = findRelation(relation, catalog)?.columns.find(
    ({ identity }) => identity !== null,
  )
  if (numbered === undefined) {
    return false
  }
  for (const change of changes) {
    if (change.kind === "insert" && changeIds.includes(change.id)) {
      const to = change.values.find(({ column }) => column === numbered.name)?.to
      // NULL and 0 ask for a number, as no value does.
      return to?.kind !== "value" || to.value === null || Number(to.value) === 0
    }
  }
  return true
}

/** The row that a statement wrote, or an empty one when it cannot be found. */
async function readAgain(
  transaction: Transaction,
  statement: ChangeStatement,
  { changes, catalog, changeSql, options }: Queue,
  isNumbered: boolean,
): Promise<AppliedChange["row"]> {
  let lastId: string | null = null
  if (isNumbered) {
    const { rows } = await transaction.execute("SELECT LAST_INSERT_ID()", [], options)
    const id = rows[0]?.[0] ?? "0"
    lastId = id === "0" ? null : id
  }
  const key = keyAfter(statement, changes, catalog, lastId)
  if (key === null) {
    return []
  }
  const { sql, params } = changeSql.buildReading(statement.relation, key, catalog)
  const { fields, rows } = await transaction.execute(sql, params, options)
  const [row] = rows
  return row === undefined || rows.length > 1
    ? []
    : fields.map(({ name }, index) => ({ column: name, value: row[index] ?? null }))
}

/** Throws a `FailedChange` when the row of an update or a delete is not as it was read. */
async function checkRow(
  transaction: Transaction,
  statement: ChangeStatement,
  queue: Queue,
): Promise<void> {
  const { changes, catalog, changeSql, options } = queue
  await explained(statement, queue, async () => {
    const { sql, params } = changeSql.buildComparison(statement, catalog)
    const { rows } = await transaction.execute(sql, params, options)
    const conflict = conflictOf(statement, changes, rows[0], changeSql.dialect)
    if (conflict !== null) {
      throw new FailedChange(conflict)
    }
  })
}

/** Runs what a statement needs, and names it when the server refuses. */
async function explained(
  statement: ChangeStatement,
  queue: Queue,
  run: () => Promise<void>,
): Promise<void> {
  const { changes, options } = queue
  try {
    await run()
  } catch (error) {
    if (error instanceof ServerError && !isStop(error, options)) {
      const column = columnIn(error.message, statement.paramColumns)
      const problem = applyProblemOf(error)
      throw new FailedChange(
        knownFailure(error, statement, queue) ??
          stoppedAt(statement, changes, problem, column, error.message, error),
      )
    }
    if (error instanceof RefusedError) {
      throw new FailedChange(refusedValue(statement, changes, error))
    }
    throw error
  }
}

/** What to say of an error whose own words do not say what to do, or null for the others. */
function knownFailure(
  error: ServerError,
  statement: ChangeStatement,
  { changes, catalog, changeSql }: Queue,
): ApplyFailure | null {
  if (!(error instanceof MysqlError)) {
    return null
  }
  const { dialect } = changeSql
  if (error.number === changedMeanwhile && statement.kind !== "insert") {
    const message = `${describeRow(statement, dialect)} was changed by someone else just now. ${nothingWritten} Drop this change, refresh the rows, then make it again.`
    return stoppedAt(statement, changes, "conflict", null, message, error)
  }
  if (
    error.number === mixedStorages &&
    storageWithoutRollback(statement.relation, catalog) !== null
  ) {
    const table = dialect.relationName(statement.relation)
    const message = `This server does not write in ${table}, which cannot undo a change, in the same transaction as in other tables (GTID consistency). ${nothingWritten} Apply the changes to ${table} apart from the others.`
    return stoppedAt(statement, changes, "error", null, message, error)
  }
  return null
}

function isStop(error: unknown, { signal }: RequestOptions): boolean {
  return signal?.aborted === true && isCancelled(error)
}

/** The column that a message names, when it is one of those written: `Data too long for column 'a'`. */
export function columnIn(message: string, written: readonly string[]): string | null {
  const name = /\bcolumn (?:[`\w$.]*\.)?[`'"]([^`'"]+)[`'"]/i.exec(message)?.[1]
  return name !== undefined && written.includes(name) ? name : null
}

/** Says what went wrong, and what stays. Throws the error when everything was undone without a reason. */
async function explainFailure(
  connection: Connection,
  { statements, options, changeSql }: Queue,
  { kept, unsure }: Progress,
  error: unknown,
): Promise<ApplyFailure> {
  if (error instanceof ConnectionError) {
    if (kept.length === 0 && unsure === "nothing") {
      throw error
    }
    const moment =
      unsure === "commit" ? "while the changes were being committed" : "while changes were written"
    const message = `The connection was lost ${moment}: they may have been written. Refresh the rows before you apply them again.`
    if (kept.length === 0) {
      throw new ConnectionError(error.problem, message)
    }
    return {
      ok: false,
      changeId: null,
      problem: "error",
      message,
      column: null,
      error: null,
      written: kept,
    }
  }
  const isStopped = isStop(error, options)
  if (!(error instanceof FailedChange) && !(error instanceof ServerError)) {
    throw error
  }
  const isLeft = kept.length === 0 && (await leftSomething(connection))
  if (kept.length === 0 && !isLeft && isStopped) {
    throw error
  }
  const failure: ApplyFailure =
    error instanceof FailedChange
      ? error.failure
      : {
          ok: false,
          changeId: null,
          problem: isStopped || !(error instanceof ServerError) ? "error" : applyProblemOf(error),
          message: isStopped ? "Cancelled." : error.message,
          column: null,
          error: isStopped || !(error instanceof ServerError) ? null : error,
        }
  if (kept.length === 0 && !isLeft) {
    return failure
  }
  const names = new Set(
    statements
      .filter(({ changeIds }) => kept.some(({ changeId }) => changeIds.includes(changeId)))
      .map(({ relation }) => changeSql.dialect.relationName(relation)),
  )
  const count = kept.length === 1 ? "1 change stays" : `${kept.length} changes stay`
  const rest = isLeft
    ? "The changes were undone, except what was written in a table that cannot undo it, such as by a trigger."
    : `${count} written in ${[...names].join(", ")}, which cannot undo ${kept.length === 1 ? "it" : "them"}. The other changes were not made.`
  const { changeId, problem, message, column, error: said } = failure
  return {
    ok: false,
    changeId,
    problem,
    message: withEnd(message, rest),
    column,
    error: said,
    written: kept,
  }
}

/** Says what stays where a message would say that nothing was written. */
function withEnd(message: string, rest: string): string {
  if (message.includes(nothingWritten)) {
    return message.replace(nothingWritten, () => rest)
  }
  const said = message.trim()
  return `${/[.!?]$/.test(said) ? said : `${said}.`} ${rest}`
}

/** Whether the rollback that just ended could not undo everything. */
async function leftSomething(connection: Connection): Promise<boolean> {
  const results = await connection.query("SHOW WARNINGS")
  return results.at(-1)?.rows.some((row) => row[1] === notRolledBack) ?? false
}
