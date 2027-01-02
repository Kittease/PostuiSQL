// Runs the statements of the SQL panel on the open connection, and keeps what they gave for the
// Results panel. Each one commits by itself, unless the user opened a transaction.
import {
  type Connection,
  type DataSource,
  type Dialect,
  isCancelled,
  ServerError,
  visible,
} from "../../core/index.ts"
import { engineOf } from "../../engines/index.ts"
import {
  type BoundSql,
  bindNamedParameters,
  messageBeforeBinding,
  namedParameters,
  positionBeforeBinding,
} from "../../sql/parameters.ts"
import { type Statement, splitStatements, statementAt } from "../../sql/statements.ts"
import { notify } from "../actions.ts"
import type { BufferContent, OpenBuffer } from "../buffers/buffers.state.ts"
import { contentOf } from "../buffers/buffers.ts"
import { busy } from "../busy.ts"
import { explainError } from "../capability.ts"
import { dropCellEditor } from "../cell-editor/cell-editor.ts"
import { confirm, type FormValues } from "../components/dialog.ts"
import type { EditorState } from "../editor/editor.ts"
import { dialectOf } from "../engine.ts"
import { wasTyped } from "../filter/typed.ts"
import type { HistoryOutcome } from "../history/entries.ts"
import { recordStatement } from "../history/record.ts"
import type { App } from "../panel.ts"
import { bringPanels, showPanel } from "../panel-sizes/arrangement.ts"
import { describeProfile } from "../profile-name.ts"
import type { AppState, Notification } from "../state.ts"
import { askParameters } from "./parameters.ts"
import { committedBy, describeCommits, describeRepeat, describeRisks, summaryOf } from "./report.ts"
import { type CellPlace, showRows } from "./rows.ts"
import type { RunFailure, StatementResult } from "./run.state.ts"

/** Runs the statements that are selected, or else the one under the cursor. */
export function runAtCursor(app: App): void {
  const { vim } = app.state.editor
  const { buffer } = vim
  const { selection } = buffer
  if (selection === undefined) {
    const statement = statementAt(buffer.text, buffer.offsetAt(buffer.cursor), dialectOf(app.state))
    startRun(app, statement === undefined ? [] : [statement], { from: 0 })
    return
  }
  const statements = splitStatements(buffer.textIn(selection), dialectOf(app.state))
  const from = buffer.offsetAt(selection.start)
  leaveSelection(app.state)
  startRun(app, statements, { from })
}

/** Runs every statement of the SQL panel, in order. */
export function runBuffer(app: App): void {
  leaveSelection(app.state)
  startRun(app, splitStatements(app.state.editor.vim.buffer.text, dialectOf(app.state)), {
    from: 0,
  })
}

/**
 * Reads the rows of what was just opened: its statement is in the SQL panel. The focus, not this,
 * shows the Results panel: a table of the last session leaves it hidden.
 */
export function runOpened(app: App): void {
  startRun(app, splitStatements(app.state.editor.vim.buffer.text, dialectOf(app.state)), {
    from: 0,
    quiet: true,
    background: true,
  })
}

/**
 * Runs again the statement whose result is on the screen, whatever the SQL panel has now, with the
 * same values for its parameters. Asks first when it did more than read.
 */
export function runAgain(app: App): void {
  const { state } = app
  const { results, failure } = state.run
  const last = results.at(-1)
  // Without rows, the Results tab is about what failed.
  const failed = state.grid === null ? failure : null
  const sql = failed?.sql ?? last?.sql
  if (sql === undefined) {
    notify(state, "Nothing was run yet. Run a statement first.")
    return
  }
  const { shown, failed: tried } = state.parameters
  const values = failed === null ? shown : tried
  startRun(app, splitStatements(sql, dialectOf(state)), {
    from: null,
    values,
    repeated: failed === null || failed.outdated,
  })
}

/**
 * Asks for the parameters again, then runs: the statements of the last form, or the one under the
 * cursor when it is another one with parameters, or when the text has changed.
 */
export function runWithParameters(app: App): void {
  const { state } = app
  leaveSelection(state)
  const { buffer } = state.editor.vim
  const { text } = buffer
  const dialect = dialectOf(state)
  const current = statementAt(text, buffer.offsetAt(buffer.cursor), dialect)
  const here =
    current !== undefined && namedParameters(current.text, dialect).length > 0 ? current : null
  const { asked } = state.parameters
  if (asked !== null && asked.text === text) {
    const { statements, from } = asked
    const isAmongThem =
      here !== null &&
      statements.some(({ start, end }) => from + start < here.end && here.start < from + end)
    if (here === null || isAmongThem) {
      startRun(app, statements, { from })
      return
    }
  }
  if (here === null) {
    notify(
      state,
      "The statement under the cursor has no parameter. Write one as :name, then run it.",
      "warning",
    )
    return
  }
  startRun(app, [here], { from: 0 })
}

/**
 * Runs the statement that starts at an offset of the SQL panel, whose filters or sort were just
 * changed.
 *
 * @param ofRows whether it was the statement of the rows on the screen. The cursor then stays on its
 * column, and the parameters that had a value keep it. Otherwise, the user is asked for them.
 */
export function runFiltered(app: App, start: number, ofRows: boolean): void {
  const { state } = app
  leaveSelection(state)
  const dialect = dialectOf(state)
  const statements = splitStatements(state.editor.vim.buffer.text, dialect)
  const statement = statements.find((one) => one.start === start)
  if (statement === undefined) {
    return
  }
  const names = namedParameters(statement.text, dialect)
  const { shown, failed } = state.parameters
  const values = ofRows
    ? [shown, failed].find((given) => names.every((name) => given[name] !== undefined))
    : undefined
  startRun(app, [statement], { from: 0, values, quiet: true, keepColumn: ofRows })
}

/**
 * Runs the SQL panel after other rows of its table were chosen, and puts the cursor on a cell of them.
 *
 * @param values those of the parameters. The user is asked when one is missing.
 * @param place the cell, or null when the user did not ask for these rows: a Results panel that is
 * hidden then stays so.
 */
export function runChosen(app: App, values: FormValues, place: CellPlace | null): void {
  const { state } = app
  leaveSelection(state)
  const dialect = dialectOf(state)
  const statements = splitStatements(state.editor.vim.buffer.text, dialect)
  const names = statements.flatMap(({ text }) => namedParameters(text, dialect))
  const isComplete = names.every((name) => values[name] !== undefined)
  startRun(app, statements, {
    from: 0,
    values: isComplete ? values : undefined,
    quiet: true,
    background: place === null,
    place,
  })
}

function leaveSelection(state: AppState): void {
  const { vim } = state.editor
  vim.leaveVisual()
  if (state.focus === "sql") {
    state.mode = vim.mode
  }
}

/** Forgets the rows on the screen and what the last run gave, and stops reading them. */
export function closeResults(app: App): void {
  const { state } = app
  const typedInRows = state.focus === "results" && state.searching?.component === undefined
  if (state.grid !== null && typedInRows && state.dialogs.length === 0) {
    // A search being typed in these rows would keep the keys.
    state.searching = null
  }
  dropCellEditor(state)
  state.grid?.close()
  state.grid = null
  state.sources = []
  const source = state.run.results.at(-1)?.source ?? null
  state.run.results = []
  state.run.failure = null
  if (source !== null) {
    app.run(() => source.close())
  }
}

/** Stops reading the rows of a buffer that is not on the screen, and forgets them. */
export function closeContent(app: App, content: BufferContent): void {
  content.grid?.close()
  content.grid = null
  content.sources = []
  const source = content.results.at(-1)?.source ?? null
  content.results = []
  content.failure = null
  if (source !== null) {
    app.run(() => source.close())
  }
}

/** Forgets the rows of every buffer: the connection they are read with is left. */
export function closeAllResults(app: App): void {
  closeResults(app)
  for (const { content } of app.state.buffers.list) {
    if (content !== null) {
      closeContent(app, content)
    }
  }
}

/** Keeps why a buffer has no rows, and the values to try again with. */
function setFailure(
  { run, parameters }: AppState,
  { content }: OpenBuffer,
  failure: RunFailure | null,
  values: FormValues,
): void {
  if (content === null) {
    run.failure = failure
    parameters.failed = values
  } else {
    content.failure = failure
    content.failedValues = values
  }
}

/**
 * Takes the rows of a buffer away, since a table that they come from has changed. The Results tab says
 * so, and the key that runs again reads them with the same statement. See `readOutdated` too.
 */
export function withdrawRows(app: App, buffer: OpenBuffer, message: string): void {
  const { state } = app
  const { results, shownValues, editor } = contentOf(state, buffer)
  const sql = results.at(-1)?.sql ?? editor.vim.buffer.text
  if (buffer.content === null) {
    closeResults(app)
  } else {
    closeContent(app, buffer.content)
  }
  const why = { sql, number: 1, message, detail: null, hint: null, outdated: true }
  setFailure(state, buffer, why, shownValues)
}

/**
 * Reads the rows that `withdrawRows` took from the table on the screen, once the catalog has its new
 * columns. Call it when the Results tab is shown. What was typed is never run: it could write.
 */
export function readOutdated(app: App): void {
  const { state } = app
  const { open, run, schema, session, editor, filter, parameters } = state
  const { connection } = session
  if (
    run.failure?.outdated !== true ||
    open?.kind !== "table" ||
    run.running ||
    schema.reading ||
    connection === null ||
    connection.closed ||
    wasTyped(editor, filter, dialectOf(state))
  ) {
    return
  }
  // Only once, whatever becomes of it.
  run.failure = null
  runChosen(app, parameters.failed, null)
}

/**
 * Gives the buffer that ran what its statements gave: the user may have gone to another one
 * meanwhile. A run that fails at once leaves the results of the run before.
 */
function setOutcome(
  app: App,
  connection: Connection,
  values: FormValues,
  results: readonly StatementResult[],
  failure: RunFailure | null,
  { keepColumn = false, place = null }: RunOptions,
): void {
  const { state } = app
  const { run } = state
  // It is there: a buffer whose statements run cannot be closed.
  const buffer = state.buffers.list.find(({ id }) => id === run.buffer)
  if (buffer === undefined) {
    return
  }
  const { content } = buffer
  const last = results.at(-1)
  if (last !== undefined) {
    const { grid: previous, results: before, shownValues } = contentOf(state, buffer)
    const { dialect } = engineOf(connection.target)
    const again =
      before.at(-1)?.sql === last.sql && hasSameValues(last.sql, shownValues, values, dialect)
    if (content === null) {
      closeResults(app)
      run.results = results
      state.parameters.shown = values
    } else {
      closeContent(app, content)
      content.results = results
      content.shownValues = values
    }
    if (last.source !== null) {
      const { windowSize } = state.settings.grid
      const keep = again ? "cell" : keepColumn ? "column" : null
      showRows(app, connection, last.source, {
        buffer: buffer.id,
        windowSize,
        previous,
        keep,
        place,
        statement: last.sql,
      })
    }
  }
  setFailure(state, buffer, failure, values)
}

/** What is particular to a run. */
interface RunOptions {
  /** Where the text of the statements starts in the SQL panel, or null when it is not there. */
  readonly from: number | null
  /** The values of the parameters. Without them, the user is asked. */
  readonly values?: FormValues | undefined
  /** Whether nothing is said when it works, because the rows are what the user asked for. */
  readonly quiet?: boolean
  /** Whether the Results panel stays hidden when it is. */
  readonly background?: boolean
  /** Whether the statements already ran, and worked. */
  readonly repeated?: boolean
  /** Whether the rows have the columns of those on the screen: the cursor then stays on its own. */
  readonly keepColumn?: boolean
  /** The cell to put the cursor on, whatever was on the screen. */
  readonly place?: CellPlace | null
}

/** The connection to run a statement on, or null when none can start now: the user is told why. */
export function readyConnection(state: AppState): Connection | null {
  const { run, session, report } = state
  if (report.opened !== null) {
    // A statement that nobody sees must not run: it could write.
    notify(
      state,
      "A report hides the SQL panel. Close it to see the statement, then run it.",
      "warning",
    )
    return null
  }
  if (run.running) {
    notify(
      state,
      "A statement is still running. Cancel it first, or wait for it to end.",
      "warning",
    )
    return null
  }
  if (session.connection === null) {
    notify(state, "Not connected. Press Enter on a profile, then run it again.", "warning")
  }
  return session.connection
}

/** Starts statements, or tells why it cannot. */
function startRun(app: App, statements: readonly Statement[], options: RunOptions): void {
  const { state } = app
  const { run } = state
  const connection = readyConnection(state)
  if (connection === null) {
    return
  }
  if (statements.length === 0) {
    notify(state, "There is no statement to run.", "warning")
    return
  }
  const { dialect } = engineOf(connection.target)
  const highest = statements.reduce(
    (most, { text }) => Math.max(most, bindNamedParameters(text, dialect).positional),
    0,
  )
  if (highest > 0) {
    notify(
      state,
      `${dialect.placeholder(highest)} cannot be given a value. Write it as :name instead.`,
      "warning",
    )
    return
  }
  run.running = true
  run.buffer = state.buffers.active
  const { editor } = state
  app.run(async () => {
    try {
      const { text } = editor.vim.buffer
      const values =
        options.values ??
        (await askParameters(app, connection, text, statements, options.from ?? 0))
      const repeated = options.repeated ?? false
      if (values !== null && (await mayRun(app, connection, statements, repeated))) {
        if (options.background !== true) {
          // Otherwise nothing would seem to happen. The focus stays where it is.
          showPanel(state, "results")
          bringPanels(state, app.screen(), ["results"])
        }
        await runAll(app, connection, statements, values, { editor, options })
      }
    } finally {
      run.running = false
    }
  })
}

/** Asks before running what can lose data. Nothing is asked when the server refuses writes. */
async function mayRun(
  app: App,
  connection: Connection,
  statements: readonly Statement[],
  repeated: boolean,
): Promise<boolean> {
  const risky = statements.filter(({ risks }) => risks.length > 0)
  const written = repeated ? statements.filter(({ writes }) => writes) : []
  const { dialect } = engineOf(connection.target)
  const isOpen = connection.transactionState === "in-transaction"
  const committing = committedBy(statements, isOpen, dialect)
  const reasons = [
    ...(risky.length > 0
      ? [describeRisks(risky)]
      : written.length > 0
        ? [describeRepeat(written)]
        : []),
    ...(committing.length > 0 ? [describeCommits(committing, dialect)] : []),
  ]
  if (connection.target.readOnly || reasons.length === 0) {
    return true
  }
  const name = describeProfile(app.state) ?? connection.target.database
  return confirm(app, {
    title: `Run ${repeated ? "again " : ""}on ${name}?`,
    message: reasons.join("\n\n"),
    yes: "Run",
    danger: true,
  })
}

/** The editor that statements come from, and what is particular to their run. */
interface Origin {
  readonly editor: EditorState
  readonly options: RunOptions
}

/** Runs statements one after the other, up to the first that fails or is cancelled. */
async function runAll(
  app: App,
  connection: Connection,
  statements: readonly Statement[],
  values: FormValues,
  { editor, options }: Origin,
): Promise<void> {
  const { state, services } = app
  const { from, quiet = false } = options
  const { dialect } = engineOf(connection.target)
  const text = editor.vim.buffer.text
  // A copy: it can be the same list, with more in it.
  const warnings = [...connection.warnings]
  forgetOutcome(state)
  // The rows on the screen must not keep the connection busy.
  state.grid?.stopCounting()
  const { windowSize } = state.settings.grid
  const count = statements.length
  const results: StatementResult[] = []
  let failure: RunFailure | null = null
  let cancelledAt = 0
  for (const [index, statement] of statements.entries()) {
    if (connection.transactionState === "idle") {
      // The next transaction is another one, also when the same run ends one and begins one.
      state.session.toldTransaction = false
    }
    const number = index + 1
    const label = count === 1 ? "Running the statement" : `Running statement ${number} of ${count}`
    const asked = new Cancellation()
    const bound = bindNamedParameters(statement.text, dialect)
    const params = bound.names.map((name) => values[name] ?? "")
    const at = services.clock.now()
    const record = (outcome: HistoryOutcome, detail: string, durationMs: number) =>
      recordStatement(app, {
        at,
        durationMs: Math.round(durationMs),
        outcome,
        detail,
        sql: statement.text,
      })
    try {
      const source = await busy(app, { label }, (signal) => {
        asked.signal = signal
        return services.data.open(connection, bound.sql, params, { signal, windowSize })
      })
      const previous = results.pop()
      if (previous !== undefined) {
        results.push(await withoutRows(previous))
      }
      const result = await resultOf(statement.text, source)
      results.push(result)
      await record("done", result.command, result.durationMs)
    } catch (error) {
      const durationMs = services.clock.now() - at
      if (asked.wasMade && isCancelled(error)) {
        await record("cancelled", "", durationMs)
      } else {
        failure = failureOf(state, error, statement.text, bound, dialect, number, count)
        await record("failed", reasonToKeep(error, bound, params, dialect), durationMs)
        if (from !== null && error instanceof ServerError && error.position !== null) {
          const position = positionBeforeBinding(statement.text, error.position, dialect)
          const offset = from + statement.start + offsetOf(statement.text, position)
          goToError(editor, text, offset)
        }
        break
      }
    }
    // Also when the statement ended just before: the user does not want the next ones.
    if (asked.wasMade && (results.length < number || number < count)) {
      cancelledAt = number
      break
    }
  }
  setOutcome(app, connection, values, results, failure, options)
  for (const warning of connection.warnings) {
    if (!warnings.includes(warning)) {
      notify(state, warning, "warning")
    }
  }
  if (failure !== null) {
    sayOutcome(state, failure.message, "error")
  } else if (cancelledAt > 0) {
    sayOutcome(state, cancelMessage(connection, cancelledAt, count, results.length), "info")
  } else if (!quiet) {
    sayOutcome(state, summaryOf(results), "success")
  }
}

/** Whether the parameters of a statement have the same values in both. */
function hasSameValues(sql: string, one: FormValues, other: FormValues, dialect: Dialect): boolean {
  return namedParameters(sql, dialect).every((name) => (one[name] ?? "") === (other[name] ?? ""))
}

/** Whether the user asked to cancel a statement. */
class Cancellation {
  signal: AbortSignal | null = null

  get wasMade(): boolean {
    return this.signal?.aborted ?? false
  }
}

/** Says how a run ended. The next run removes the message: it would hide what comes next. */
function sayOutcome(state: AppState, message: string, level: Notification["level"]): void {
  state.run.outcome = message
  notify(state, message, level)
}

/** Forgets how the last run ended, in the status line too. */
function forgetOutcome(state: AppState): void {
  const { outcome } = state.run
  if (outcome !== null) {
    state.notifications = state.notifications.filter(({ message }) => message !== outcome)
    state.run.outcome = null
  }
  state.run.failure = null
}

/** How many results there have been, to number the next one. */
let numbered = 0

async function resultOf(sql: string, source: DataSource): Promise<StatementResult> {
  const { fields, command, lastDurationMs, notices } = source
  const hasRows = fields.length > 0
  if (!hasRows) {
    await source.close()
  }
  numbered++
  return {
    id: numbered,
    sql,
    fields,
    source: hasRows ? source : null,
    command: command ?? "SELECT",
    durationMs: lastDurationMs,
    notices,
  }
}

async function withoutRows(result: StatementResult): Promise<StatementResult> {
  const { id, sql, fields, source, command, durationMs, notices } = result
  await source?.close()
  return { id, sql, fields, source: null, command, durationMs, notices }
}

function failureOf(
  state: AppState,
  error: unknown,
  sql: string,
  bound: BoundSql,
  dialect: Dialect,
  number: number,
  count: number,
): RunFailure {
  const reason = messageBeforeBinding(explainError(state, error), bound, dialect)
  const place = count === 1 ? "" : `Statement ${number} of ${count}: `
  const known = error instanceof ServerError ? error : null
  const detail = known?.detail ?? null
  const hint = known?.hint ?? null
  return {
    sql,
    number,
    message: `${place}${oneLine(reason)}`,
    detail: detail === null ? null : oneLine(detail),
    hint: hint === null ? null : oneLine(hint),
    outdated: false,
  }
}

/**
 * The message of an error for the history, as the server wrote it. Empty when it quotes the value of
 * a parameter, which must not be written to the disk: it can be a password.
 */
function reasonToKeep(
  error: unknown,
  bound: BoundSql,
  params: readonly string[],
  dialect: Dialect,
): string {
  const message = error instanceof Error ? error.message : String(error)
  return params.some((value) => value !== "" && message.includes(value))
    ? ""
    : oneLine(messageBeforeBinding(message, bound, dialect))
}

/** A text of the server on one line, without what would disturb the terminal. */
export function oneLine(text: string): string {
  return visible(text.replace(/\s*\n\s*/g, " ").trim())
}

function cancelMessage(
  { transactionState }: Connection,
  number: number,
  count: number,
  done: number,
): string {
  if (done === number) {
    return `Cancelled after statement ${number} of ${count}.`
  }
  const what = count === 1 ? "Cancelled." : `Cancelled at statement ${number} of ${count}.`
  // A query is then only given up, as `DataSource` says.
  return transactionState === "in-transaction"
    ? `${what} The server still ends it, to keep the transaction open.`
    : what
}

/** The offset in `text` of a position of the server, which counts characters from 1. */
function offsetOf(text: string, position: number): number {
  return [...text].slice(0, position - 1).join("").length
}

/** Moves the cursor to an error, unless the user went on with the text since `text` was run. */
function goToError({ vim }: EditorState, text: string, offset: number): void {
  if (vim.mode === "normal" && vim.playing === undefined && vim.buffer.text === text) {
    vim.moveTo(vim.buffer.positionAt(offset))
  }
}
