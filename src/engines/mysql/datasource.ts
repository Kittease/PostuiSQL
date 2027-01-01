// Runs a statement of MySQL or MariaDB and gives its rows a window at a time, as `DataSource`
// describes. Unlike on PostgreSQL, to stop a statement never breaks the transaction it is in.
import {
  type Connection,
  cancelledError,
  type DataSource,
  type Dialect,
  defaultSettings,
  type Field,
  isCancelled,
  type Notice,
  type OpenOptions,
  RefusedError,
  type RequestOptions,
  type ResultSet,
  type Row,
  type RowWindow,
  ServerError,
  type Value,
} from "../../core/index.ts"
import { firstPageRows, nextPageRows } from "../../core/pages.ts"
import { orAborted, Turns } from "../../core/turns.ts"
import { checkWindow, closedError, runOnce } from "../../db/kept-rows.ts"
import { SharedWindows } from "../../db/shared-windows.ts"
import { WindowCache } from "../../db/window-cache.ts"
import { splitStatements } from "../../sql/statements.ts"
import { MysqlError } from "./errors.ts"
import { type QueryShape, readShape } from "./query-shape.ts"
import { classOf } from "./type-numbers.ts"
import { type WindowForm, WindowSql } from "./window-sql.ts"

/** The server cannot read the text, which can be because of what we add to it. */
const syntaxError = 1064

/** Two columns have one name, or one has a name that a table cannot have: refused in another query. */
const unusableNames: ReadonlySet<number> = new Set([1060, 1166])

/** MySQL reads a temporary table only once in a statement. */
const cannotReopen = 1137

/**
 * How long a window or a count that nobody waits for any more can go on. To stop it takes another
 * session on the server, which costs more than most windows do.
 */
const patienceMs = 100

/**
 * Runs one statement, or its first window when it can be read in windows.
 *
 * @param dialect that of the server.
 * @param cache holds the windows. Only a test needs to give one, to look at it.
 */
export async function openDataSource(
  connection: Connection,
  sql: string,
  params: readonly Value[],
  options: OpenOptions,
  dialect: Dialect,
  cache: WindowCache = new WindowCache(),
): Promise<DataSource> {
  const statements = splitStatements(sql, dialect)
  const statement = statements[0]
  const { windowSize = defaultSettings.grid.windowSize, signal, timeoutMs } = options
  const shape =
    statement !== undefined && statements.length === 1 && statement.wrappable
      ? readShape(statement.text, dialect)
      : null
  // Several statements are refused by the connection, with its own message.
  if (shape === null) {
    return runOnce(connection, sql, params, { signal, timeoutMs })
  }
  checkWindow(0, windowSize)
  const source = new WindowedSource(connection, sql, shape, params, dialect, cache)
  try {
    await source.open(windowSize, { signal, timeoutMs })
  } catch (error) {
    if (error instanceof MysqlError && error.number === syntaxError) {
      // Without what we added: the error is then about the text of the user, or there is none.
      return runOnce(connection, sql, params, { signal, timeoutMs })
    }
    throw error
  }
  return source
}

/** Receives the rows of `DataSource.readAll`. */
type TakeRows = (rows: readonly Row[]) => Promise<void>

/** What the server says of the way it reads a query. */
interface Reading {
  readonly sorts: boolean
  readonly estimatedRows: number | null
}

/** Runs its statement again for each window that is not in the cache. */
class WindowedSource implements DataSource {
  readonly sql: string
  readonly command = null
  readonly truncated = false
  readonly #connection: Connection
  readonly #shape: QueryShape
  readonly #params: readonly Value[]
  readonly #dialect: Dialect
  readonly #windows: SharedWindows
  /** One request at a time, so that those given up before their turn are never sent. */
  readonly #turns = new Turns()
  /** Gives up each request that is not over. */
  readonly #stops = new Set<AbortController>()
  #statements: WindowSql
  #form: WindowForm
  #fields: readonly Field[] = []
  #notices: readonly Notice[] = []
  #estimate: number | null = null
  #lastDurationMs = 0
  #closed = false

  constructor(
    connection: Connection,
    sql: string,
    shape: QueryShape,
    params: readonly Value[],
    dialect: Dialect,
    cache: WindowCache,
  ) {
    this.#connection = connection
    this.sql = sql
    this.#shape = shape
    this.#params = params
    this.#dialect = dialect
    this.#statements = new WindowSql(shape, [], dialect, connection.server.versionNumber)
    this.#form = this.#statements.firstForm
    this.#windows = new SharedWindows(cache, (offset, limit, stop, timeoutMs) =>
      this.#readWindow(offset, limit, stop, timeoutMs),
    )
  }

  get fields(): readonly Field[] {
    return this.#fields
  }

  get notices(): readonly Notice[] {
    return this.#notices
  }

  get lastDurationMs(): number {
    return this.#lastDurationMs
  }

  /** Reads the first window, and chooses how to read the others. */
  async open(size: number, options: RequestOptions): Promise<void> {
    await this.#ask(options, async (stop) => {
      const { timeoutMs } = options
      const key = await this.#readKey(stop, timeoutMs)
      const { versionNumber } = this.#connection.server
      this.#statements = new WindowSql(this.#shape, key, this.#dialect, versionNumber)
      const rows = await this.#readFirst(size, stop, timeoutMs)
      if (this.#statements.isOrdered) {
        this.#form = "keys"
      }
      if (rows.length < size && this.#form === "limited" && this.#shape.isSorted) {
        // They fit in one window now, and may not after a write.
        this.#form = "sorted"
      } else if (rows.length === size && this.#form !== "inside") {
        const { sorts, estimatedRows } = await this.#readPlan(stop, timeoutMs)
        this.#estimate = estimatedRows
        if (sorts && this.#form === "limited") {
          // The next windows would not follow this one. It is read again when it is asked for.
          this.#form = "sorted"
          return
        }
      }
      this.#windows.keep(0, size, rows)
    })
  }

  async fetch(offset: number, limit: number, options: RequestOptions = {}): Promise<RowWindow> {
    checkWindow(offset, limit)
    this.#checkOpen()
    return this.#windows.fetch(offset, limit, options)
  }

  async estimateCount(options: RequestOptions = {}): Promise<number | null> {
    this.#checkOpen()
    if (options.signal?.aborted) {
      throw cancelledError()
    }
    return this.#windows.total ?? this.#estimate
  }

  async countRows(options: RequestOptions = {}): Promise<number> {
    this.#checkOpen()
    if (options.signal?.aborted) {
      throw cancelledError()
    }
    const known = this.#windows.total
    if (known !== null) {
      return known
    }
    const sql = this.#statements.count(this.#fields.length)
    const { rows } = await this.#ask(options, (stop) =>
      this.#request(stop, true, (signal) =>
        this.#connection.execute(sql, this.#params, { signal, timeoutMs: options.timeoutMs }),
      ),
    )
    const total = Number(rows[0]?.[0])
    this.#windows.setTotal(total)
    return total
  }

  refresh(): void {
    this.#windows.forget()
  }

  async readAll(take: TakeRows, options: RequestOptions = {}): Promise<void> {
    this.#checkOpen()
    await this.#ask(options, (stop) =>
      this.#request(stop, false, (signal) =>
        this.#readPages(take, { signal, timeoutMs: options.timeoutMs }),
      ),
    )
  }

  async close(): Promise<void> {
    this.#closed = true
    this.#windows.close()
    for (const stop of [...this.#stops]) {
      stop.abort()
    }
  }

  #checkOpen(): void {
    if (this.#closed) {
      throw closedError()
    }
  }

  /**
   * The columns of the primary key of the table that the query reads, or none when it reads more, or
   * when the server does not tell.
   */
  async #readKey(stop: AbortController, timeoutMs: number | undefined): Promise<readonly string[]> {
    const { tableQuery } = this.#shape
    if (tableQuery === null) {
      return []
    }
    const sql = `SHOW KEYS FROM ${tableQuery.table} WHERE Key_name = 'PRIMARY'`
    const result = await this.#tryTo(stop, timeoutMs, sql, [])
    if (result === null) {
      return []
    }
    const columns = result.rows.map((row) => valueIn(result.fields, row, "column_name"))
    const named = columns.filter((column) => column !== null)
    return named.length === columns.length ? named : []
  }

  /** Reads the first window, with the names and the origins of the columns. */
  async #readFirst(
    size: number,
    stop: AbortController,
    timeoutMs: number | undefined,
  ): Promise<readonly Row[]> {
    try {
      const sql = this.#statements.window(this.#statements.firstForm, 0, size, null)
      const { fields, notices, rows } = await this.#timed(sql, stop, false, timeoutMs)
      this.#fields = fields
      this.#notices = notices
      return rows
    } catch (error) {
      if (!(error instanceof MysqlError && unusableNames.has(error.number))) {
        throw error
      }
    }
    // The query alone tells its columns, and then gives its first rows.
    return this.#request(stop, false, async (signal) => {
      const start = performance.now()
      const options = { signal, timeoutMs }
      const portal = await this.#connection.openPortal(this.#statements.text, this.#params, options)
      try {
        const { rows } = await portal.fetch(size, options)
        this.#fields = portal.fields
        this.#lastDurationMs = performance.now() - start
        return rows
      } finally {
        await portal.close()
      }
    })
  }

  /** Asks how the server reads the whole query. It can refuse, as for a view that hides its tables. */
  async #readPlan(stop: AbortController, timeoutMs: number | undefined): Promise<Reading> {
    const sql = `EXPLAIN FORMAT=TRADITIONAL ${this.#statements.text}`
    const plan = await this.#tryTo(stop, timeoutMs, sql, this.#params)
    return plan === null
      ? { sorts: this.#shape.isSorted, estimatedRows: null }
      : readingOf(plan, this.#shape)
  }

  async #readWindow(
    offset: number,
    limit: number,
    stop: AbortController,
    timeoutMs: number | undefined,
  ): Promise<readonly Row[]> {
    const read = async () => {
      const sql = this.#statements.window(this.#form, offset, limit, this.#fields.length)
      return (await this.#timed(sql, stop, true, timeoutMs)).rows
    }
    try {
      return await read()
    } catch (error) {
      if (error instanceof MysqlError && error.number === cannotReopen && this.#form === "keys") {
        // A temporary table, which cannot be read for its keys and for its rows at once.
        this.#form = "limited"
        return read()
      }
      throw error
    }
  }

  /** Makes a request that the signal of `options` gives up. */
  async #ask<T>(
    options: RequestOptions,
    request: (stop: AbortController) => Promise<T>,
  ): Promise<T> {
    const stop = new AbortController()
    const abort = () => stop.abort()
    if (options.signal?.aborted) {
      abort()
    }
    options.signal?.addEventListener("abort", abort)
    try {
      return await request(stop)
    } finally {
      options.signal?.removeEventListener("abort", abort)
    }
  }

  /** Runs a statement that the rows can do without, and returns null when the server refuses it. */
  async #tryTo(
    stop: AbortController,
    timeoutMs: number | undefined,
    sql: string,
    params: readonly Value[],
  ): Promise<ResultSet | null> {
    try {
      return await this.#request(stop, false, (signal) =>
        this.#connection.execute(sql, params, { signal, timeoutMs }),
      )
    } catch (error) {
      if (!stop.signal.aborted && (error instanceof ServerError || isCancelled(error))) {
        return null
      }
      throw error
    }
  }

  /** Runs a statement for a window, and remembers how long it took. */
  async #timed(
    sql: string,
    stop: AbortController,
    isPatient: boolean,
    timeoutMs: number | undefined,
  ): Promise<ResultSet> {
    return this.#request(stop, isPatient, async (signal) => {
      const start = performance.now()
      const result = await this.#connection.execute(sql, this.#params, { signal, timeoutMs })
      this.#lastDurationMs = performance.now() - start
      return result
    })
  }

  /** Runs the statement once, and gives its rows to `take`. */
  async #readPages(take: TakeRows, options: RequestOptions): Promise<void> {
    const sql = this.#statements.whole(this.#form)
    const portal = await this.#connection.openPortal(sql, this.#params, options)
    try {
      if (!haveSameColumns(portal.fields, this.#fields)) {
        throw new RefusedError(
          "The columns of this result have changed since it was read. Run the statement again.",
        )
      }
      let size = firstPageRows
      let done = false
      while (!done) {
        const page = await portal.fetch(size, options)
        await take(page.rows)
        if (options.signal?.aborted) {
          throw cancelledError()
        }
        done = page.done
        size = nextPageRows(page.rows, size)
      }
    } finally {
      await portal.close()
    }
  }

  /**
   * Does `work` when the requests made before are over.
   *
   * @param isPatient whether the caller only looks at rows. Once given up, it is told at once, and the
   * statement is only stopped when it takes long.
   */
  async #request<T>(
    stop: AbortController,
    isPatient: boolean,
    work: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    this.#stops.add(stop)
    try {
      const endTurn = await this.#turns.take(stop.signal)
      const cancel = new AbortController()
      let timer: ReturnType<typeof setTimeout> | undefined
      const giveUp = () => {
        if (isPatient) {
          timer = setTimeout(() => cancel.abort(), patienceMs)
        } else {
          cancel.abort()
        }
      }
      stop.signal.addEventListener("abort", giveUp)
      const run = async (): Promise<T> => {
        try {
          return await work(cancel.signal)
        } finally {
          stop.signal.removeEventListener("abort", giveUp)
          clearTimeout(timer)
          endTurn()
        }
      }
      return isPatient ? await orAborted(run(), stop.signal) : await run()
    } finally {
      this.#stops.delete(stop)
    }
  }
}

/** The value of a row in the column of that name, whose case depends on the server. */
function valueIn(fields: readonly Field[], row: Row, wanted: string): Value {
  for (const [index, { name }] of fields.entries()) {
    if (name.toLowerCase() === wanted) {
      return row[index] ?? null
    }
  }
  return null
}

/** Reads the table of `EXPLAIN`, which has a row for each table that the query reads. */
function readingOf({ fields, rows }: ResultSet, { tableQuery }: QueryShape): Reading {
  const sorts = rows.some((row) => (valueIn(fields, row, "extra") ?? "").includes("filesort"))
  const first = rows[0]
  const count = first === undefined ? null : valueIn(fields, first, "rows")
  if (tableQuery === null || first === undefined || rows.length > 1 || count === null) {
    return { sorts, estimatedRows: null }
  }
  const kept = Number(valueIn(fields, first, "filtered") ?? "100")
  const way = valueIn(fields, first, "type")
  // Without an index, the server often knows nothing of how many rows the conditions keep.
  const isBlind =
    tableQuery.filter !== "" && kept >= 100 && (way === "ALL" || way === "index" || way === null)
  return { sorts, estimatedRows: isBlind ? null : Math.round((Number(count) * kept) / 100) }
}

/**
 * Whether two runs of a statement gave the same columns: a table can change between them. The type of
 * a computed column says nothing: inside another query, the server can choose another one. Neither do
 * the labels of an `ENUM`, which the catalog can have read in between.
 */
function haveSameColumns(one: readonly Field[], other: readonly Field[]): boolean {
  return (
    one.length === other.length &&
    one.every(({ name, typeOid, tableOid, columnNumber }, index) => {
      const same = other[index]
      return (
        same !== undefined &&
        same.name === name &&
        same.tableOid === tableOid &&
        same.columnNumber === columnNumber &&
        (columnNumber === 0 || classOf(same.typeOid) === classOf(typeOid))
      )
    })
  )
}
