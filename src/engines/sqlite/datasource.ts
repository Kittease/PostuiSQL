// Runs a statement of SQLite and gives its rows a window at a time, as `DataSource` describes.
import type { Connection, RequestOptions } from "../../core/connection.ts"
import type { DataSource, OpenOptions, RowWindow } from "../../core/datasource.ts"
import { cancelledError, RefusedError } from "../../core/errors.ts"
import { firstPageRows, nextPageRows } from "../../core/pages.ts"
import type { Field, Notice, ResultSet, Row, Value } from "../../core/result.ts"
import { defaultSettings } from "../../core/settings.ts"
import { orAborted, Turns } from "../../core/turns.ts"
import { checkWindow, closedError, runOnce } from "../../db/kept-rows.ts"
import { SharedWindows } from "../../db/shared-windows.ts"
import { WindowCache } from "../../db/window-cache.ts"
import { splitStatements } from "../../sql/statements.ts"
import type { SqliteConnection } from "./connection.ts"
import { sqliteDialect } from "./dialect.ts"
import { sqliteConnectionOf } from "./service.ts"
import { declaredOf } from "./values.ts"

/** The most rows of a page of `readAll`: as many as one answer of the process holds. */
const largestPage = 5000

/**
 * How long a statement that nobody waits for any more can go on. To stop it ends its process, and the
 * file is then opened again: that takes longer than most windows do.
 */
const patienceMs = 100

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
  const statements = splitStatements(sql, sqliteDialect)
  const statement = statements[0]
  const { windowSize = defaultSettings.grid.windowSize, signal, timeoutMs } = options
  // Several statements are refused by the connection, with its own message.
  if (statement === undefined || statements.length > 1 || !statement.wrappable) {
    return runOnce(connection, sql, params, { signal, timeoutMs })
  }
  checkWindow(0, windowSize)
  const source = new WindowedSource(
    sqliteConnectionOf(connection),
    sql,
    statement.text,
    params,
    cache,
  )
  await source.open(windowSize, { signal, timeoutMs })
  return source
}

/** Receives the rows of `DataSource.readAll`. */
type TakeRows = (rows: readonly Row[]) => Promise<void>

/**
 * What to do when a request is given up. To stop a statement costs the session, with all it holds.
 *
 * - `asked`: the user stops what they ran. Only an open transaction is worth more than that: the
 *   statement then goes on, and nobody waits for it.
 * - `whole`: the same, but what was started is waited for, since it gives rows to its caller.
 * - `background`: the rows are not needed any more. The caller is told at once, and the statement is
 *   only stopped when it takes long and the session holds nothing.
 */
type GivingUp = "asked" | "whole" | "background"

/**
 * Runs its statement again for each window that is not in the cache. SQLite reads the tables in the
 * same order each time, and keeps the order of the rows that a sort finds equal.
 */
class WindowedSource implements DataSource {
  readonly sql: string
  readonly command = null
  readonly truncated = false
  readonly notices: readonly Notice[] = []
  readonly #connection: SqliteConnection
  /** The statement alone, without its semicolon. */
  readonly #text: string
  readonly #params: readonly Value[]
  readonly #windows: SharedWindows
  /** One request at a time, so that those given up before their turn are never sent. */
  readonly #turns = new Turns()
  /** Gives up each request that is not over. */
  readonly #stops = new Set<AbortController>()
  #fields: readonly Field[] = []
  #lastDurationMs = 0
  #closed = false

  constructor(
    connection: SqliteConnection,
    sql: string,
    text: string,
    params: readonly Value[],
    cache: WindowCache,
  ) {
    this.#connection = connection
    this.sql = sql
    this.#text = text
    this.#params = params
    this.#windows = new SharedWindows(cache, async (offset, limit, stop, timeoutMs) => {
      const { rows } = await this.#readWindow(offset, limit, stop, timeoutMs, "background")
      return rows
    })
  }

  get fields(): readonly Field[] {
    return this.#fields
  }

  get lastDurationMs(): number {
    return this.#lastDurationMs
  }

  /** Reads the first window. */
  async open(size: number, options: RequestOptions): Promise<void> {
    const { fields, rows } = await this.#ask(options, (stop) =>
      this.#readWindow(0, size, stop, options.timeoutMs, "asked"),
    )
    this.#fields = fields
    this.#windows.keep(0, size, rows)
  }

  async fetch(offset: number, limit: number, options: RequestOptions = {}): Promise<RowWindow> {
    checkWindow(offset, limit)
    this.#checkOpen()
    return this.#windows.fetch(offset, limit, options)
  }

  /** SQLite guesses nothing: the count is only known once it was made, or the end was seen. */
  async estimateCount(options: RequestOptions = {}): Promise<number | null> {
    this.#checkOpen()
    if (options.signal?.aborted) {
      throw cancelledError()
    }
    return this.#windows.total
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
    const count = `SELECT count(*) FROM (\n${this.#text}\n)`
    const { rows } = await this.#ask(options, (stop) =>
      this.#request(stop, "background", (signal) =>
        this.#connection.execute(count, this.#params, { signal, timeoutMs: options.timeoutMs }),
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
      this.#request(stop, "whole", (signal) =>
        this.#readPages(take, stop.signal, signal, options.timeoutMs),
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

  /** Reads a window, and remembers how long it took. */
  async #readWindow(
    offset: number,
    limit: number,
    stop: AbortController,
    timeoutMs: number | undefined,
    givingUp: GivingUp,
  ): Promise<ResultSet> {
    return this.#request(stop, givingUp, async (signal) => {
      const start = performance.now()
      const result = await this.#connection.readWindow(
        this.#text,
        this.#params,
        { offset, limit },
        { signal, timeoutMs },
      )
      this.#lastDurationMs = performance.now() - start
      return result
    })
  }

  /** Runs the statement once, and gives its rows to `take`. */
  async #readPages(
    take: TakeRows,
    givenUp: AbortSignal,
    signal: AbortSignal,
    timeoutMs: number | undefined,
  ): Promise<void> {
    const portal = await this.#connection.openPortal(this.#text, this.#params, {
      signal,
      timeoutMs,
    })
    try {
      if (!haveSameColumns(portal.fields, this.#fields)) {
        throw new RefusedError(
          "The columns of this result have changed since it was read. Run the statement again.",
        )
      }
      let size = firstPageRows
      let done = false
      while (!done) {
        // Without the signal: the rows are ready, and stopping a page would end the session.
        const page = await portal.fetch(size, { timeoutMs })
        if (givenUp.aborted) {
          throw cancelledError()
        }
        await take(page.rows)
        done = page.done
        size = Math.min(largestPage, nextPageRows(page.rows, size))
      }
    } finally {
      await portal.close()
    }
  }

  /** Does `work` when the requests made before are over, whether they were given up or not. */
  async #request<T>(
    stop: AbortController,
    givingUp: GivingUp,
    work: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    this.#stops.add(stop)
    try {
      const endTurn = await this.#turns.take(stop.signal)
      const cancel = new AbortController()
      const leave = new AbortController()
      let timer: ReturnType<typeof setTimeout> | undefined
      const giveUp = () => {
        if (givingUp === "background") {
          leave.abort()
          timer = setTimeout(() => {
            if (!this.#connection.hasSomethingToLose) {
              cancel.abort()
            }
          }, patienceMs)
        } else if (this.#connection.transactionState === "idle") {
          // Its caller waits for the end of the session, to be told what was lost with it.
          cancel.abort()
        } else if (givingUp === "asked") {
          leave.abort()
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
      return await orAborted(run(), leave.signal)
    } finally {
      this.#stops.delete(stop)
    }
  }
}

/**
 * Whether two runs of a statement gave the same columns: a table can change between them. The type of
 * a computed column is that of the values that were read, so it says nothing.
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
        (columnNumber === 0 || declaredOf(same.typeOid) === declaredOf(typeOid))
      )
    })
  )
}
