// Runs a statement of PostgreSQL and gives its rows a window at a time, as `DataSource` describes.
import type { Connection, RequestOptions } from "../../core/connection.ts"
import type { DataSource, OpenOptions, RowWindow } from "../../core/datasource.ts"
import { cancelledError, PgError, RefusedError } from "../../core/errors.ts"
import { firstPageRows, nextPageRows } from "../../core/pages.ts"
import type { Field, Notice, ResultSet, Row, Value } from "../../core/result.ts"
import { defaultSettings } from "../../core/settings.ts"
import { Turns } from "../../core/turns.ts"
import { checkWindow, closedError, runOnce } from "../../db/kept-rows.ts"
import { SharedWindows } from "../../db/shared-windows.ts"
import { WindowCache } from "../../db/window-cache.ts"
import { rowsOfCopy } from "../../pg/copy-rows.ts"
import { movedBy } from "../../pg/results.ts"
import { type Statement, splitStatements } from "../../sql/statements.ts"
import { postgresqlDialect } from "./dialect.ts"
import { type PlanNode, parseExplain } from "./explain.ts"

export { maxKeptRows } from "../../db/kept-rows.ts"

/**
 * Runs one statement, or its first window when it can be read in windows.
 *
 * @param cache holds the windows. Only a test needs to give one, to look at it.
 */
export async function openDataSource(
  connection: Connection,
  sql: string,
  params: readonly Value[] = [],
  options: OpenOptions = {},
  cache: WindowCache = new WindowCache(),
): Promise<DataSource> {
  const statements = splitStatements(sql, postgresqlDialect)
  const statement = statements[0]
  const { windowSize = defaultSettings.grid.windowSize, signal, timeoutMs } = options
  // The server refuses several statements, with its own message.
  if (statement === undefined || statements.length > 1 || !statement.wrappable) {
    return runOnce(connection, sql, params, { signal, timeoutMs })
  }
  checkWindow(0, windowSize)
  const source = new WindowedSource(connection, sql, statement, params, cache)
  await source.open(windowSize, { signal, timeoutMs })
  return source
}

/** Text put around the statement of the user. */
interface Wrapping {
  readonly before: string
  readonly after: string
}

/**
 * How a window is read.
 *
 * - `any`: as fast as the server can. Two windows may not agree on the order of the rows.
 * - `serial`: without parallel processes, which give rows in the order they find them.
 * - `sorted`: also sorts all the rows for each window. Otherwise the server only sorts as many as
 *   `LIMIT` needs, and rows with equal keys change places from one window to the next.
 */
type WindowOrder = "any" | "serial" | "sorted"

/**
 * A query that calls a function which is not safe in parallel gets no parallel plan. The server
 * looks for one in the whole text, but does not run a `WITH` query that nothing reads.
 */
const serialPrefix =
  "WITH postuisql_serial AS (SELECT pg_catalog.set_config('', '', true)) SELECT * FROM (\n"

/** What comes before a query whose rows are copied. */
const copyStart = "COPY ("

/** A limit too large for the server to sort less, and which keeps the plan the same everywhere. */
const everyRow = "LIMIT 9223372036854775807"

function windowQuery(offset: number, limit: number, order: WindowOrder): Wrapping {
  const range = `LIMIT ${limit} OFFSET ${offset}`
  switch (order) {
    case "any":
      return { before: "SELECT * FROM (\n", after: `\n) AS q ${range}` }
    case "serial":
      return { before: serialPrefix, after: `\n) AS q ${range}` }
    case "sorted":
      return {
        before: `${serialPrefix}SELECT * FROM (\n`,
        after: `\n) AS q ${everyRow}) AS q ${range}`,
      }
  }
}

/** Receives the rows of `DataSource.readAll`. */
type TakeRows = (rows: readonly Row[]) => Promise<void>

/** Runs its statement again for each window that is not in the cache. */
class WindowedSource implements DataSource {
  readonly sql: string
  readonly command = null
  readonly truncated = false
  readonly #connection: Connection
  readonly #statement: Statement
  readonly #params: readonly Value[]
  readonly #windows: SharedWindows
  /** One request at a time, so that those given up before their turn are never sent. */
  readonly #turns = new Turns()
  /** Stops each request that is not over. */
  readonly #stops = new Set<AbortController>()
  #fields: readonly Field[] = []
  #notices: readonly Notice[] = []
  #order: WindowOrder = "serial"
  #estimate: number | null = null
  #lastDurationMs = 0
  #closed = false

  constructor(
    connection: Connection,
    sql: string,
    statement: Statement,
    params: readonly Value[],
    cache: WindowCache,
  ) {
    this.#connection = connection
    this.sql = sql
    this.#statement = statement
    this.#params = params
    this.#windows = new SharedWindows(cache, async (offset, limit, stop, timeoutMs) => {
      const query = windowQuery(offset, limit, this.#order)
      return (await this.#timed(query, stop, timeoutMs)).rows
    })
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
    const query = windowQuery(0, size, "any")
    const { fields, notices, rows } = await this.#ask(options, (stop) =>
      this.#timed(query, stop, options.timeoutMs),
    )
    this.#fields = fields
    this.#notices = notices
    if (rows.length === size) {
      const explain = { before: `EXPLAIN (FORMAT JSON) ${query.before}`, after: query.after }
      const plan = await this.#ask(options, (stop) =>
        this.#request(explain, stop, options.timeoutMs),
      )
      const root = parseExplain(plan.rows.map(([line]) => line ?? "").join("\n"))[0]?.root
      if (root !== undefined) {
        this.#estimate = estimatedRowsOf(root)
        if (hasNode(root, /Sort$/)) {
          this.#order = "sorted"
        }
        if (this.#order === "sorted" || hasNode(root, /^Gather/)) {
          // The next windows would not follow this one. It is read again when it is asked for.
          return
        }
      }
    }
    this.#windows.keep(0, size, rows)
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
    const query = { before: "SELECT pg_catalog.count(*) FROM (\n", after: "\n) AS q" }
    const { rows } = await this.#ask(options, (stop) =>
      this.#request(query, stop, options.timeoutMs),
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
    await this.#ask(options, (stop) => this.#readPages(take, stop, options.timeoutMs))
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

  /** Makes a request that the signal of `options` stops. */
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

  /** Runs the statement of the user as it is, and gives its rows to `take`. */
  async #readPages(
    take: TakeRows,
    stop: AbortController,
    timeoutMs: number | undefined,
  ): Promise<void> {
    const cancel = new AbortController()
    // In a transaction block, cancelling would break it: the page that is being read then ends.
    const abort = () => {
      if (this.#connection.transactionState === "idle") {
        cancel.abort()
      }
    }
    this.#stops.add(stop)
    stop.signal.addEventListener("abort", abort)
    try {
      const endTurn = await this.#turns.take(stop.signal)
      try {
        const options: RequestOptions = { signal: cancel.signal, timeoutMs }
        if (this.#canCopy()) {
          await this.#copyRows(take, options)
          return
        }
        const portal = await this.#connection.openPortal(
          this.#statement.text,
          this.#params,
          options,
        )
        try {
          this.#checkColumns(portal.fields)
          let size = firstPageRows
          let done = false
          while (!done) {
            const page = await portal.fetch(size, options)
            if (stop.signal.aborted) {
              throw cancelledError()
            }
            await take(page.rows)
            done = page.done
            size = nextPageRows(page.rows, size)
          }
        } finally {
          await portal.close()
        }
      } finally {
        endTurn()
      }
    } catch (error) {
      throw error instanceof PgError ? asWritten(error, 0, this.sql, this.#statement) : error
    } finally {
      stop.signal.removeEventListener("abort", abort)
      this.#stops.delete(stop)
    }
  }

  /**
   * Whether COPY can give the rows. It takes no parameters, and a result without columns has nothing
   * to copy. In a transaction block, stopping it would break the transaction.
   */
  #canCopy(): boolean {
    return (
      this.#connection.copyOut !== undefined &&
      this.#connection.transactionState === "idle" &&
      this.#params.length === 0 &&
      this.#fields.length > 0
    )
  }

  /** Gives the rows of the statement to `take` as COPY sends them. */
  async #copyRows(take: TakeRows, options: RequestOptions): Promise<void> {
    const query = `${serialPrefix}${this.#statement.text}\n) AS q`
    const { signal, timeoutMs } = options
    try {
      const copy = await this.#connection.copyOut?.(`${copyStart}${query}) TO STDOUT`, {
        signal,
        timeoutMs,
        // At the same place as in the COPY, for the positions in errors.
        describe: " ".repeat(copyStart.length) + query,
      })
      if (copy === undefined) {
        // `#canCopy` was not asked. Going on would pass for a result without rows.
        throw new RefusedError("This server has no COPY.")
      }
      try {
        this.#checkColumns(copy.fields)
        for await (const piece of copy) {
          // The last piece can wait here while nothing is left to stop on the server.
          if (signal?.aborted) {
            throw cancelledError()
          }
          await take(rowsOfCopy(piece))
        }
      } finally {
        await copy.close()
      }
    } catch (error) {
      // `#readPages` takes it for an error about the statement alone.
      throw error instanceof PgError
        ? movedBy(error, -(copyStart.length + serialPrefix.length))
        : error
    }
  }

  #checkColumns(fields: readonly Field[]): void {
    if (!haveSameColumns(fields, this.#fields)) {
      throw new RefusedError(
        "The columns of this result have changed since it was read. Run the statement again.",
      )
    }
  }

  /** Makes a request, and remembers how long it took. */
  async #timed(
    query: Wrapping,
    stop: AbortController,
    timeoutMs: number | undefined,
  ): Promise<ResultSet> {
    let start = 0
    const result = await this.#request(query, stop, timeoutMs, () => {
      start = performance.now()
    })
    this.#lastDurationMs = performance.now() - start
    return result
  }

  /** Runs the statement inside `query`, when the requests made before are over. */
  async #request(
    query: Wrapping,
    stop: AbortController,
    timeoutMs: number | undefined,
    onStart: () => void = () => {},
  ): Promise<ResultSet> {
    this.#stops.add(stop)
    try {
      const endTurn = await this.#turns.take(stop.signal)
      try {
        onStart()
        const text = `${query.before}${this.#statement.text}${query.after}`
        return await this.#execute(text, stop.signal, timeoutMs)
      } finally {
        endTurn()
      }
    } catch (error) {
      throw error instanceof PgError
        ? asWritten(error, query.before.length, this.sql, this.#statement)
        : error
    } finally {
      this.#stops.delete(stop)
    }
  }

  /**
   * Runs a statement that is only a reading of ours. In a transaction block, giving it up does not
   * cancel it on the server: that would break the transaction, and lose what the user wrote.
   */
  #execute(sql: string, signal: AbortSignal, timeoutMs: number | undefined): Promise<ResultSet> {
    const cancel = new AbortController()
    const running = this.#connection.execute(sql, this.#params, {
      signal: cancel.signal,
      timeoutMs,
    })
    return new Promise<ResultSet>((resolve, reject) => {
      const abort = () => {
        if (this.#connection.transactionState === "idle") {
          cancel.abort()
        } else {
          reject(cancelledError())
        }
      }
      signal.addEventListener("abort", abort)
      const cleanUp = () => signal.removeEventListener("abort", abort)
      running.then(
        (result) => {
          cleanUp()
          resolve(result)
        },
        (error: unknown) => {
          cleanUp()
          reject(error)
        },
      )
    })
  }
}

/** Whether two runs of a statement gave the same columns: a table can change between them. */
function haveSameColumns(one: readonly Field[], other: readonly Field[]): boolean {
  return (
    one.length === other.length &&
    one.every((field, index) => {
      const { name, typeOid, tableOid, columnNumber } = field
      const same = other[index]
      return (
        same !== undefined &&
        same.name === name &&
        same.typeOid === typeOid &&
        same.tableOid === tableOid &&
        same.columnNumber === columnNumber
      )
    })
  )
}

/** What the planner expects below the LIMIT of a window, which is the top of its plan. */
function estimatedRowsOf(root: PlanNode): number {
  const read = root.children.find((child) => child.subplan === null)
  return (root.type === "Limit" && read !== undefined ? read : root).estimatedRows
}

/** Tells whether a plan has a step of a type. */
function hasNode(node: PlanNode, type: RegExp): boolean {
  return type.test(node.type) || node.children.some((child) => hasNode(child, type))
}

/** Tells an error about a wrapped statement as if the text of the user had been sent. */
function asWritten(error: PgError, added: number, sql: string, statement: Statement): PgError {
  const before = countCharacters(sql.slice(0, statement.start))
  const length = countCharacters(statement.text)
  if (error.code !== "42601" || error.position === null || error.position <= added + length) {
    return movedBy(error, before - added)
  }
  // What the server finds after the statement is our parenthesis.
  return new PgError({
    severity: error.severity,
    code: error.code,
    message: "syntax error at end of input",
    hint: error.hint,
    position: before + length + 1,
  })
}

/** Counts as the server does: an emoji is one character, and has a length of 2. */
function countCharacters(text: string): number {
  return [...text].length
}
