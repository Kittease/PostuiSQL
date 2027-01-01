// A SQLite file that is open. Only the process that owns it uses this module, since each of its calls
// blocks until SQLite is done: see owner.ts.
import { statSync } from "node:fs"
import { resolve } from "node:path"
import { DatabaseSync, type StatementSync } from "node:sqlite"
import { firstPageRows, nextPageRows } from "../../core/pages.ts"
import type { Row, Value } from "../../core/result.ts"
import { commandOf, countsChanges, isTransactionCommand, startOfStatement } from "./command.ts"
import { isHeld, lacksLog, openToRead, refusedWrite, unsafeNode } from "./read-only.ts"
import { prepareWatched, sourcesOf } from "./sources.ts"
import { type BoundValue, boundValue, HeldClasses, textOf, typeNumbers } from "./values.ts"

/** The most rows that one answer holds: a larger one would block the interface when it arrives. */
export const maxAnswerRows = 5000

/** The most characters of values in one answer, for the same reason. One row always fits. */
const maxAnswerLength = 1_000_000

/** Where the rows of a query wait to be read, when it can have any number of them. */
const waitingTable = "temp.postuisql_waiting_rows"

/** `SQLITE_FULL`. */
const noRoom = 13
/** `SQLITE_RANGE`: a value for a parameter that is not there. */
const outOfRange = 25

const severalStatements = "Only one statement can run at a time here. Remove the others."

const noRoomToWait =
  "There is no room left on the disk for the temporary file where the rows of the query wait to be read. Free some space, then try again."

/** How to open a file. */
export interface FileOptions {
  readonly file: string
  readonly readOnly: boolean
  /** How long a statement waits for another program that locks the file. */
  readonly lockTimeoutMs: number
}

/** Why something failed. */
export interface Failure {
  /**
   * `sqlite` for an error of SQLite, `read-only` for one that means that only reading is allowed, in
   * our words, and `refused` for what we did not let it do. `missing`, `folder` and `denied` are for
   * a file that cannot be opened, and `log` for one that lacks the two files of the WAL mode.
   */
  readonly reason: "sqlite" | "read-only" | "refused" | "missing" | "folder" | "denied" | "log"
  /** The extended code of SQLite, or 0. */
  readonly code: number
  readonly message: string
}

/** A column of a result, with where its values come from, as `sourcesOf` finds it. */
export interface SourceColumn {
  readonly name: string
  /** Null, as the table, for what is computed. */
  readonly schema: string | null
  /** The table or the view. */
  readonly table: string | null
  /** Null for what is computed and, when there is a table, for the number of its rows. */
  readonly column: string | null
  /** The type as the table declares it, such as `VARCHAR(20)`. Null when it declares none. */
  readonly type: string | null
  /** What its values add to the number of that type: see `HeldClasses.held`. */
  readonly held: number
}

/** How to run a statement of a text. */
export interface RunOptions {
  /** Where to look for it in the text. */
  readonly from: number
  /** Refuses a text with other statements. */
  readonly only: boolean
  /** Refuses what would end the transaction that it runs in. */
  readonly inside: boolean
  /** Runs it on a connection that can only read. */
  readonly reading: boolean
  /** Only gives these rows, when it is a query. Null for all of them. */
  readonly window: Window | null
  /**
   * Keeps the rows of a query in a temporary table until they are read, and not in memory, so that
   * there can be any number of them. Nothing else may run before `dropRows`, or the last page.
   */
  readonly stored: boolean
}

/** A part of the rows of a query. */
export interface Window {
  readonly offset: number
  readonly limit: number
}

/** What one statement did. Its rows come apart, in pages. */
export interface Outcome {
  readonly columns: readonly SourceColumn[]
  /** As `commandOf` names it. */
  readonly command: string
  /** How many rows it gives, or changed when it gives none. Null when it has no count. */
  readonly rowCount: number | null
}

/** Some of the rows that wait to be read. */
export interface RowPage {
  readonly rows: readonly Row[]
  /** Whether other rows are left. */
  readonly more: boolean
}

/** A statement of a list, with what it is expected to do. */
export interface ListedStatement {
  readonly sql: string
  readonly params: readonly Value[]
  /**
   * The type of the column that each parameter is written to or compared with, as `Column.typeOid`
   * has it. Bytes need it, and so do the numbers of a column that converts nothing. Without it, a
   * parameter is a text, which SQLite converts for the columns of numbers.
   */
  readonly paramTypes?: readonly number[]
  /** How many rows it must give or change: any other count undoes the list. Null for any count. */
  readonly expectedRows: number | null
}

/** What the statements of a list that have the same text have in common. */
export interface Shape {
  readonly columns: readonly SourceColumn[]
  readonly command: string
}

/** What one statement of a list did. */
export interface ListedOutcome {
  /** Its place in `ListOutcome.shapes`. */
  readonly shape: number
  /** As in `Outcome`. */
  readonly rowCount: number | null
}

/** What a list of statements did. */
export interface ListOutcome {
  readonly shapes: readonly Shape[]
  /** One for each statement, when every one of them worked. Empty otherwise. */
  readonly outcomes: readonly ListedOutcome[]
  /** The statement that undid the list, from 0. Null when it is none, as when `COMMIT` fails. */
  readonly failedAt: number | null
  /** What SQLite said. Null for a statement that only had another count of rows. */
  readonly failure: Failure | null
  /** How many rows that statement gave or changed. */
  readonly rowCount: number | null
}

/** An error that carries a `Failure`. */
export class FileError extends Error {
  readonly failure: Failure

  constructor(failure: Failure) {
    super(failure.message)
    this.name = "FileError"
    this.failure = failure
  }
}

/** The fields that Node adds to an error of SQLite. */
interface SqliteFailure extends Error {
  readonly errcode?: number
}

/** What to say of an error that a call of this module threw. */
export function failureOf(error: unknown): Failure {
  if (error instanceof FileError) {
    const { reason, code, message } = error.failure
    return { reason, code, message }
  }
  const { errcode, message } = error as SqliteFailure
  return { reason: "sqlite", code: errcode ?? 0, message }
}

function refused(message: string): FileError {
  return new FileError({ reason: "refused", code: 0, message })
}

/** The error of `statSync`, which is right for any name natively on Windows, unlike others. */
interface SystemFailure extends Error {
  readonly code?: string
}

/** Refuses what SQLite would only call "unable to open database file". */
function checkFile(path: string): void {
  let isFolder = false
  try {
    isFolder = statSync(path).isDirectory()
  } catch (error) {
    const { code, message } = error as SystemFailure
    const reason = code === "ENOENT" || code === "ENOTDIR" ? "missing" : "denied"
    throw new FileError({ reason, code: 0, message })
  }
  if (isFolder) {
    throw new FileError({ reason: "folder", code: 0, message: "" })
  }
}

/**
 * The URL that opens a file which is there, and never creates it, as a path alone would. SQLite reads
 * `%`, `?` and `#` in a URL, and takes any other character as it is.
 *
 * `pathToFileURL` would bring the URLs of Node into the executable, with the tables of international
 * domain names: 0.13 MB, which every user would download.
 *
 * @param path a whole path.
 */
export function urlOf(path: string, readOnly: boolean, platform = process.platform): string {
  const slashed = platform === "win32" ? path.replaceAll("\\", "/") : path
  const escaped = slashed.replaceAll("%", "%25").replaceAll("?", "%3f").replaceAll("#", "%23")
  // `C:/notes.db` needs a slash before it, and what follows the first two is otherwise a server.
  return `file://${escaped.startsWith("/") ? "" : "/"}${escaped}?mode=${readOnly ? "ro" : "rw"}`
}

/** Opens a file and reads it once. When that fails, nothing stays open. */
function openDatabase({ file, readOnly, lockTimeoutMs }: FileOptions): DatabaseSync {
  const url = urlOf(resolve(file), readOnly)
  const db = readOnly
    ? openToRead(url, lockTimeoutMs)
    : new DatabaseSync(url, { timeout: lockTimeoutMs })
  try {
    if (readOnly && !isHeld(db)) {
      throw refused(unsafeNode(process.versions.node))
    }
    // SQLite reads nothing before it is asked to. This also undoes what a crash left.
    db.prepare("SELECT count(*) FROM sqlite_schema").all()
  } catch (error) {
    // Windows neither renames nor removes a file that is still open.
    db.close()
    const { code, message } = failureOf(error)
    throw lacksLog(code, file) ? new FileError({ reason: "log", code, message }) : error
  }
  return db
}

/** The error of a connection that may only read, which says so when SQLite does not. */
function readingError(error: unknown): unknown {
  const { reason, code, message } = failureOf(error)
  const refusal = reason === "sqlite" ? refusedWrite(code, message) : null
  return refusal === null ? error : new FileError({ reason: "read-only", code, message: refusal })
}

/** A statement that is ready to run, several times if need be. */
interface Prepared {
  readonly statement: StatementSync
  /** Without what they hold, which is only known once the statement ran. */
  readonly columns: readonly SourceColumn[]
  /** One for each column. */
  readonly classes: readonly HeldClasses[]
  readonly command: string
}

/** The columns of a statement that ran, with what they hold. */
function columnsOf({ columns, classes }: Prepared): readonly SourceColumn[] {
  return columns.map(
    ({ name, schema, table, column, type }, index): SourceColumn => ({
      name,
      schema,
      table,
      column,
      type,
      held: classes[index]?.held ?? 0,
    }),
  )
}

/** The rows of a query that wait in `waitingTable`, numbered from 1. */
interface WaitingRows {
  readonly db: DatabaseSync
  /** Gives the rows after a number, up to another one. */
  readonly read: StatementSync
  readonly classes: readonly HeldClasses[]
  readonly count: number
  /** How many were read. */
  given: number
  /** How many to read next. */
  size: number
  /** The first page, until it is asked for: it is read at once, to know what the columns hold. */
  first: RowPage | null
}

/** A SQLite file that is open, and the rows that the last statement gave. */
export class DatabaseFile {
  readonly #options: FileOptions
  readonly #main: DatabaseSync
  /** A second connection, for the transactions that may only read on a file that can be written. */
  #reader: DatabaseSync | null = null
  #rows: Row[] = []
  #given = 0
  /** In place of `#rows` for a query whose rows are stored. */
  #waiting: WaitingRows | null = null

  /** Opens a file that exists. Throws a `FileError` or an error of SQLite, and then keeps nothing. */
  constructor(options: FileOptions) {
    this.#options = options
    checkFile(options.file)
    this.#main = openDatabase(options)
  }

  /** The version of SQLite, such as `3.53.4`. */
  get version(): string {
    return String(this.#main.prepare("SELECT sqlite_version() AS version").get()?.version)
  }

  /** Whether a transaction is open. */
  get inTransaction(): boolean {
    return this.#main.isTransaction || this.#reader?.isTransaction === true
  }

  /**
   * Runs the first statement of a text that starts at `from`, and keeps its rows for `nextRows`.
   * Returns null when there is none.
   */
  run(
    sql: string,
    params: readonly Value[],
    options: RunOptions,
  ): { readonly outcome: Outcome; readonly end: number } | null {
    this.dropRows()
    const start = startOfStatement(sql, options.from)
    if (start >= sql.length) {
      return null
    }
    try {
      return this.#runAt(start, sql, params, options)
    } catch (error) {
      throw options.reading || this.#options.readOnly ? readingError(error) : error
    }
  }

  #runAt(
    start: number,
    sql: string,
    params: readonly Value[],
    { only, inside, reading, window, stored }: RunOptions,
  ): { readonly outcome: Outcome; readonly end: number } {
    const db = reading ? this.#readingConnection() : this.#main
    const text = sql.slice(start)
    const prepared = prepare(db, text)
    // SQLite reads one statement and leaves the rest, without a word.
    const end = start + prepared.statement.sourceSQL.length
    if (only && startOfStatement(sql, end) < sql.length) {
      throw refused(severalStatements)
    }
    if (inside) {
      checkInside(prepared.command)
    }
    checkCount(db, sql.slice(start, end), prepared.command, params)
    const bound = params.map((value) => boundValue(value, typeNumbers.text))
    const isQuery = prepared.command === "SELECT"
    // The statement of the user was read first: its errors and the names of its columns are its own.
    const query = isQuery && window !== null ? windowOf(prepared.statement.sourceSQL, window) : null
    const rowCount =
      isQuery && stored
        ? this.#store(db, prepared, query ?? prepared.statement.sourceSQL, bound)
        : this.#execute(query === null ? prepared : withText(db, prepared, query), bound)
    return { outcome: { columns: columnsOf(prepared), command: prepared.command, rowCount }, end }
  }

  /**
   * Runs statements in one transaction, and keeps their rows one after the other for `nextRows`.
   * The first that fails, or that has another count of rows than expected, undoes them all.
   */
  runList(statements: readonly ListedStatement[]): ListOutcome {
    this.dropRows()
    const known = new Map<string, number>()
    const prepared: Prepared[] = []
    const outcomes: ListedOutcome[] = []
    let at: number | null = null
    const undone = (failure: Failure | null, rowCount: number | null): ListOutcome => {
      this.#undo()
      return { shapes: [], outcomes: [], failedAt: at, failure, rowCount }
    }
    try {
      // Takes the right to write first: to ask for it halfway can fail when another program writes.
      this.#main.exec(this.#options.readOnly ? "BEGIN" : "BEGIN IMMEDIATE")
      for (const [index, { sql, params, paramTypes, expectedRows }] of statements.entries()) {
        at = index
        // The same text with fewer values must be checked again.
        const key = `${params.length} ${sql}`
        const shape = known.get(key) ?? prepared.length
        if (shape === prepared.length) {
          prepared.push(this.#prepareListed(sql, params))
          known.set(key, shape)
        }
        const one = prepared[shape]
        if (one === undefined) {
          continue
        }
        const rowCount = this.#execute(
          one,
          params.map((value, place) => boundValue(value, paramTypes?.[place] ?? typeNumbers.text)),
        )
        if (expectedRows !== null && rowCount !== expectedRows) {
          return undone(null, rowCount)
        }
        outcomes.push({ shape, rowCount })
      }
      at = null
      this.#main.exec("COMMIT")
    } catch (error) {
      return undone(failureOf(this.#options.readOnly ? readingError(error) : error), null)
    }
    const shapes = prepared.map((one): Shape => ({ columns: columnsOf(one), command: one.command }))
    return { shapes, outcomes, failedAt: null, failure: null, rowCount: null }
  }

  /**
   * Runs a statement that gives no rows once for each row of values, in the transaction that is
   * already open. Stops at the first that fails: `failedAt` is then its place among the rows, and the
   * caller undoes the transaction. `rowCount` is how many rows they all changed.
   */
  runForRows(sql: string, rows: readonly Row[], paramTypes: readonly number[]): ListOutcome {
    this.dropRows()
    let at = 0
    let changed = 0
    try {
      const prepared = this.#prepareListed(
        sql,
        paramTypes.map((): Value => null),
      )
      for (const [index, row] of rows.entries()) {
        at = index
        changed +=
          this.#execute(
            prepared,
            row.map((value, place) => boundValue(value, paramTypes[place] ?? typeNumbers.text)),
          ) ?? 0
      }
    } catch (error) {
      return { shapes: [], outcomes: [], failedAt: at, failure: failureOf(error), rowCount: null }
    }
    return { shapes: [], outcomes: [], failedAt: null, failure: null, rowCount: changed }
  }

  /** The next rows of what ran last, at most `maxAnswerRows` of them. */
  nextRows(): RowPage {
    if (this.#waiting !== null) {
      const page = this.#waiting.first ?? readWaiting(this.#waiting)
      this.#waiting.first = null
      if (!page.more) {
        this.dropRows()
      }
      return page
    }
    const from = this.#given
    const last = Math.min(this.#rows.length, from + maxAnswerRows)
    let end = from
    let length = 0
    while (end < last && (end === from || length < maxAnswerLength)) {
      for (const value of this.#rows[end] ?? []) {
        length += value?.length ?? 0
      }
      end++
    }
    const rows = this.#rows.slice(from, end)
    const more = end < this.#rows.length
    this.#given = end
    if (!more) {
      this.dropRows()
    }
    return { rows, more }
  }

  /** Forgets the rows that were not read. */
  dropRows(): void {
    this.#rows = []
    this.#given = 0
    const waiting = this.#waiting
    this.#waiting = null
    waiting?.db.exec(`DROP TABLE IF EXISTS ${waitingTable}`)
  }

  /** Closes the file. An open transaction is undone. */
  close(): void {
    this.#reader?.close()
    this.#main.close()
  }

  #readingConnection(): DatabaseSync {
    if (this.#options.readOnly) {
      return this.#main
    }
    const { file, lockTimeoutMs } = this.#options
    this.#reader ??= openDatabase({ file, readOnly: true, lockTimeoutMs })
    return this.#reader
  }

  #prepareListed(sql: string, params: readonly Value[]): Prepared {
    const prepared = prepare(this.#main, sql)
    if (startOfStatement(sql, prepared.statement.sourceSQL.length) < sql.length) {
      throw refused(severalStatements)
    }
    checkInside(prepared.command)
    checkCount(this.#main, sql, prepared.command, params)
    return prepared
  }

  /**
   * Runs a statement to its end: one that stops halfway would keep the file locked. Returns its
   * `rowCount`.
   */
  #execute(
    { statement, classes, command }: Prepared,
    params: readonly BoundValue[],
  ): number | null {
    if (classes.length === 0) {
      const { changes } = runChecked(() => statement.run(...params))
      return countsChanges(command) ? Number(changes) : null
    }
    const before = this.#rows.length
    runChecked(() => {
      for (const row of statement.iterate(...params) as unknown as Iterable<unknown[]>) {
        this.#rows.push(textsOf(row, classes))
      }
    })
    return this.#rows.length - before
  }

  /**
   * Runs a query to its end, and leaves its rows in a temporary table, which SQLite keeps in a
   * temporary file when it is large. Returns how many there are.
   *
   * `node:sqlite` cannot do with less: compiled by scriptc 0.6.0, `iterate` reads every row before it
   * gives the first one, and a query that stays open would keep the file locked.
   */
  #store(
    db: DatabaseSync,
    prepared: Prepared,
    query: string,
    params: readonly BoundValue[],
  ): number | null {
    // Without a type, a column converts nothing.
    const names = prepared.columns.map((_, index) => `c${index}`).join(", ")
    try {
      // With a column that refuses NULL, SQLite only undoes the INSERT when the disk is full. It would
      // undo the transaction of the user otherwise.
      db.exec(`CREATE TEMP TABLE postuisql_waiting_rows (${names}, kept NOT NULL DEFAULT 0)`)
    } catch {
      // `PRAGMA query_only` refuses it.
      return this.#execute(withText(db, prepared, query), params)
    }
    try {
      const insert = db.prepare(`INSERT INTO ${waitingTable} (${names})\n${query}`)
      const { changes } = runChecked(() => insert.run(...params))
      const waiting: WaitingRows = {
        db,
        read: prepare(
          db,
          `SELECT ${names} FROM ${waitingTable} WHERE rowid > ? AND rowid <= ? ORDER BY rowid`,
        ).statement,
        classes: prepared.classes,
        count: Number(changes),
        given: 0,
        size: firstPageRows,
        first: null,
      }
      waiting.first = readWaiting(waiting)
      this.#waiting = waiting
      return waiting.count
    } catch (error) {
      db.exec(`DROP TABLE IF EXISTS ${waitingTable}`)
      const { code } = failureOf(error)
      throw code === noRoom
        ? new FileError({ reason: "sqlite", code, message: noRoomToWait })
        : error
    }
  }

  #undo(): void {
    this.dropRows()
    // SQLite undoes some errors by itself, such as a full disk.
    if (this.#main.isTransaction) {
      this.#main.exec("ROLLBACK")
    }
  }
}

function prepare(db: DatabaseSync, sql: string): Prepared {
  const { statement, reads } = prepareWatched(db, sql)
  statement.setReturnArrays(true)
  statement.setReadBigInts(true)
  const described = statement.columns()
  const columns = sourcesOf(db, sql, described, reads)
  const classes = described.map(({ type, column }) => new HeldClasses(type, column === null))
  return { statement, columns, classes, command: commandOf(statement.sourceSQL) }
}

/**
 * A query that only gives some of the rows of another one, in the same order.
 *
 * The limit is not written as a plain number, or SQLite would count on it to choose how to read the
 * tables: two windows of different sizes could then disagree on the order of the rows.
 */
function windowOf(query: string, { offset, limit }: Window): string {
  return `SELECT * FROM (\n${query.replace(/;\s*$/, "")}\n) LIMIT 0 + ${limit} OFFSET ${offset}`
}

/** A statement with the columns of `prepared`, and another text. */
function withText(
  db: DatabaseSync,
  { columns, classes, command }: Prepared,
  text: string,
): Prepared {
  return { statement: prepare(db, text).statement, columns, classes, command }
}

/** The next page of the rows that wait in the temporary table. */
function readWaiting(waiting: WaitingRows): RowPage {
  const { read, classes, count } = waiting
  const rows: Row[] = []
  let length = 0
  while (waiting.given < count && rows.length < maxAnswerRows && length < maxAnswerLength) {
    const from = waiting.given
    const size = Math.min(waiting.size, maxAnswerRows - rows.length)
    const found: Row[] = []
    for (const row of read.all(from, from + size) as unknown as unknown[][]) {
      const texts = textsOf(row, classes)
      for (const text of texts) {
        length += text?.length ?? 0
      }
      found.push(texts)
      rows.push(texts)
    }
    waiting.given = Math.min(count, from + size)
    waiting.size = nextPageRows(found, size)
  }
  return { rows, more: waiting.given < count }
}

/** The values of a row as texts. Takes note of what its columns hold. */
function textsOf(row: readonly unknown[], classes: readonly HeldClasses[]): Value[] {
  // Neither `row[index]`, for the reason of `jsonObjectOf` of src/core/json.ts, nor `entries()`, which
  // makes a pair for each cell: a large read then took 20 % longer.
  return row.map((value, index) => {
    const text = textOf(value)
    classes[index]?.add(value, text)
    return text
  })
}

function checkInside(command: string): void {
  if (isTransactionCommand(command)) {
    throw refused(
      `${command} is refused here: these statements already run in one transaction, which ends by itself. Remove it to run the rest.`,
    )
  }
}

/** Does `work`, and says in our words that there are too many values. Nothing ran then. */
function runChecked<T>(work: () => T): T {
  try {
    return work()
  } catch (error) {
    throw isOutOfRange(error)
      ? refused("There are more values than parameters in the statement. Remove some.")
      : error
  }
}

function isOutOfRange(error: unknown): boolean {
  return (error as SqliteFailure).errcode === outOfRange
}

/**
 * Refuses a statement with a parameter that has no value, which SQLite would take for NULL. SQLite
 * does not tell how many it has, but it refuses a value too many: so one more is given to its
 * `EXPLAIN`, which has the same parameters and runs nothing.
 */
function checkCount(
  db: DatabaseSync,
  sql: string,
  command: string,
  params: readonly Value[],
): void {
  // EXPLAIN does apply a PRAGMA, which takes no parameter anyway.
  if (command === "PRAGMA" || command === "EXPLAIN" || !/[?:@$]/.test(sql)) {
    return
  }
  const oneMore = [...params, null]
  try {
    db.prepare(`EXPLAIN ${sql.slice(startOfStatement(sql))}`).all(...oneMore)
  } catch {
    // Either every parameter has its value, or the statement itself will say what is wrong.
    return
  }
  throw refused("A parameter of the statement has no value. Give one value for each.")
}
