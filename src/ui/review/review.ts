// The review of the queue: the SQL that writes it, which the user reads before it runs in one
// transaction.
import {
  type ApplyFailure,
  type ApplyOptions,
  type ApplyResult,
  type Change,
  type ChangeStatement,
  type Connection,
  type Engine,
  isCancelled,
  visible,
} from "../../core/index.ts"
import { engineOf } from "../../engines/index.ts"
import { focusPanel, notify } from "../actions.ts"
import { busy } from "../busy.ts"
import { explainError, mayEdit } from "../capability.ts"
import { changesList, countChanges, describeChange } from "../changes.ts"
import { goToId } from "../components/list.ts"
import { WrappedRows } from "../detail/rows.ts"
import { RowScroll } from "../detail/scroll.ts"
import type { App } from "../panel.ts"
import { isShown } from "../panel-sizes/arrangement.ts"
import { describeProfile } from "../profile-name.ts"
import { missingColumns } from "../queue/required.ts"
import { goToChangedRow, showApplied } from "../queued-rows.ts"
import { firstLines, ScriptLines } from "./script.ts"

/** The name of the overlay in the contexts of the keymap. */
export const reviewComponent = "review"

/** The same while it says why the changes were not applied, in a context inside the other one. */
export const failedComponent = "review-failure"

type Catalog = NonNullable<ApplyOptions["catalog"]>

/** A paragraph above the SQL. */
export interface ReviewLine {
  readonly text: string
  readonly tone: "text" | "warning" | "error"
}

/** Why the changes were not applied. */
interface Failure {
  /** The change at fault, or null when no single one is. */
  readonly change: Change | null
  readonly lines: readonly ReviewLine[]
}

/** The queue as it was when the review opened, and the SQL that writes it. */
export class Review {
  readonly changes: readonly Change[]
  /** The number of the connection that the changes are about, the only one they are written to. */
  readonly connectionId: number
  /** What the SQL was made from: it runs with the same. */
  readonly catalog: Catalog
  readonly statements: readonly ChangeStatement[]
  /** What is shown: the start of the transaction, each statement, then its end. */
  readonly script: readonly string[]
  readonly warnings: readonly string[]
  readonly scroll: RowScroll
  readonly #firstLines: readonly number[]
  /** Whether the statements are running. */
  applying = false
  failure: Failure | null = null

  /**
   * Throws a `RefusedError` when a change cannot be written as SQL.
   *
   * @param connectionId that of the queue that the changes come from.
   */
  constructor(changes: readonly Change[], catalog: Catalog, engine: Engine, connectionId: number) {
    const { statements, warnings } = engine.buildChanges(changes, catalog)
    const { dialect } = engine
    const { begin, commit } = dialect.transaction
    const script = [`${begin};`, ...statements.map(({ display }) => `${display};`), `${commit};`]
    this.changes = changes
    this.connectionId = connectionId
    this.catalog = catalog
    this.statements = statements
    this.warnings = [...warnings, ...missingWarnings(changes, catalog)]
    this.script = script
    const length = script.reduce((sum, sql) => sum + sql.length, 0)
    const rowsFor = (width: number) => new WrappedRows(new ScriptLines(script, dialect), width)
    this.scroll = new RowScroll(length, rowsFor)
    this.#firstLines = firstLines(script)
  }

  /** The statement that starts on a line of the script, or null. */
  statementAt(line: number): ChangeStatement | null {
    // The first line of the script starts the transaction.
    const index = this.#firstLines.indexOf(line) - 1
    return index < 0 || index >= this.statements.length ? null : (this.statements[index] ?? null)
  }

  /** Whether a statement writes the change that failed. */
  hasFailed({ changeIds }: ChangeStatement): boolean {
    const change = this.failure?.change ?? null
    return change !== null && changeIds.includes(change.id)
  }

  /** Says why nothing was written, and shows the statement at fault. */
  fail(change: Change | null, lines: readonly ReviewLine[]): void {
    this.failure = { change, lines }
    const index = this.statements.findIndex((statement) => this.hasFailed(statement))
    if (index >= 0) {
      this.scroll.goToLine(this.#firstLines[index + 1] ?? 0)
    }
  }
}

/** Names the columns that new rows still need, once for each table and list of columns. */
function missingWarnings(changes: readonly Change[], { relations }: Catalog): string[] {
  const found = new Set<string>()
  for (const change of changes) {
    const missing = change.kind === "insert" ? missingColumns(change, relations) : []
    if (missing.length > 0) {
      const { schema, name } = change.relation
      const needs = `A new row of ${schema}.${name} has no value for ${missing.join(", ")}.`
      found.add(visible(`${needs} The server will probably refuse it.`))
    }
  }
  return [...found]
}

/** Opens the review of the queued changes, or tells why it cannot. */
export function openReview(app: App): void {
  const { state } = app
  const { connection } = state.session
  if (!mayEdit(state)) {
    return
  }
  if (state.queue.changes.length === 0) {
    notify(state, "There is nothing to apply.")
    return
  }
  if (connection === null) {
    notify(state, "Not connected. Press Enter on a profile, then apply the changes.", "warning")
    return
  }
  // A report has transactions of its own: the changes are applied once the query that runs is over.
  if (connection.transactionState !== "idle" && state.report.refreshing === 0) {
    const { commit, rollback } = engineOf(connection.target).dialect.transaction
    const text = `A transaction is open. Run ${commit} or ${rollback} before you apply.`
    notify(state, text, "warning")
    return
  }
  app.run(() => showReview(app, connection))
}

async function showReview(app: App, connection: Connection): Promise<void> {
  const { state, services } = app
  const { revision, changes, connectionId } = state.queue
  const label = "Reading the tables"
  const { relations, foreignKeys } = await busy(app, { label, cancellable: false }, () =>
    services.catalog.snapshot(connection),
  )
  if (state.queue.revision !== revision) {
    // Changed meanwhile, or emptied with its connection: what was read may not be about it.
    openReview(app)
    return
  }
  const engine = engineOf(connection.target)
  state.review = new Review(changes, { relations, foreignKeys }, engine, connectionId)
}

/**
 * Runs the statements of the review in one transaction, on the connection that its changes are about
 * and on no other: another database can have the same tables.
 */
export function applyReview(app: App, review: Review): void {
  const { state } = app
  const { run, session } = state
  const { connection } = session
  if (review.applying || connection === null) {
    return
  }
  // Must never happen: the queue and the review go with their connection.
  if (review.connectionId !== session.connectionId) {
    const here = describeProfile(state) ?? "this server"
    const text = `Nothing was written: these changes were queued on another connection, not on ${here}. Discard them in Changes, then make them again.`
    review.fail(null, [{ text, tone: "error" }])
    return
  }
  if (run.running) {
    notify(
      state,
      "A statement is still running. Cancel it first, or wait for it to end.",
      "warning",
    )
    return
  }
  review.applying = true
  review.failure = null
  // Neither another statement nor the end of the connection may come in the middle.
  run.running = true
  // The rows on the screen must not keep the connection busy.
  state.grid?.stopCounting()
  app.run(async () => {
    try {
      await write(app, connection, review)
    } finally {
      review.applying = false
      run.running = false
    }
  })
}

async function write(app: App, connection: Connection, review: Review): Promise<void> {
  const { state, services } = app
  const { changes, catalog } = review
  const count = countChanges(changes.length)
  let result: ApplyResult
  try {
    result = await busy(app, { label: `Applying ${count}` }, (signal) =>
      services.data.apply(connection, changes, { signal, catalog }),
    )
  } catch (error) {
    if (isCancelled(error)) {
      notify(state, "Cancelled. Nothing was written.")
    } else {
      review.fail(null, [{ text: visible(explainError(state, error)), tone: "error" }])
    }
    return
  }
  if (!result.ok) {
    const { changeId, written = [] } = result
    const change = changes.find(({ id }) => id === changeId) ?? null
    const lines = explainFailure(result, change)
    if (written.length === 0) {
      review.fail(change, lines)
      return
    }
    // These must not be written again, by the review or by the queue.
    const ids = new Set(written.map((one) => one.changeId))
    showApplied(state, written)
    state.queue.settle(ids)
    const left = state.queue.changes
    if (left.length === 0) {
      state.review = null
      notify(state, lines.map(({ text }) => text).join(" "), "error")
      return
    }
    const next = new Review(left, catalog, engineOf(connection.target), review.connectionId)
    next.fail(change === null || ids.has(change.id) ? null : change, lines)
    state.review = next
    return
  }
  showApplied(state, result.applied)
  // Its history too: undo must not bring back what is written.
  state.queue.reset()
  state.review = null
  notify(state, `${count} applied.`, "success")
}

/** Says which change failed and why. */
function explainFailure(failure: ApplyFailure, change: Change | null): ReviewLine[] {
  const { message, error } = failure
  const lines: ReviewLine[] = []
  if (change !== null) {
    const { schema, name } = change.relation
    const text = visible(`Failed: ${schema}.${name} ${describeChange(change)}`)
    lines.push({ text, tone: "text" })
  }
  // The message already says what stays, when something does.
  const isSaid = failure.written !== undefined || message.includes("Nothing was written")
  const end = isSaid ? "" : " Nothing was written."
  const said = message.replace(/\s+/g, " ").trim()
  const sentence = /[.!?]$/.test(said) ? said : `${said}.`
  lines.push({ text: visible(sentence + end), tone: "error" })
  for (const [name, text] of [
    ["Detail", error?.detail ?? null],
    ["Hint", error?.hint ?? null],
  ] as const) {
    if (text !== null) {
      lines.push({ text: visible(`${name}: ${text.replace(/\s+/g, " ")}`), tone: "text" })
    }
  }
  return lines
}

/** Closes the review, unless its statements are running. */
export function closeReview(app: App, review: Review): void {
  if (!review.applying) {
    app.state.review = null
  }
}

/**
 * Closes the review and goes to the change that failed: in the list, then to its row. A hidden
 * list stays hidden when there is a row to go to.
 */
export function goToFailedChange(app: App, review: Review): void {
  const { state } = app
  const change = review.failure?.change ?? null
  state.review = null
  if (change === null || isShown(state, "changes")) {
    focusPanel(state, "changes")
  }
  if (change !== null) {
    goToId(changesList(state), change.id)
    goToChangedRow(app, change)
  }
}
