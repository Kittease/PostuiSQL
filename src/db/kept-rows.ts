// The rows of a statement that runs once, such as `UPDATE ... RETURNING`: they are kept here, up to a
// limit, since it cannot run again to give them.
import type { Connection, Portal, RequestOptions } from "../core/connection.ts"
import type { DataSource, RowWindow } from "../core/datasource.ts"
import { ConnectionError, cancelledError, RefusedError } from "../core/errors.ts"
import type { Field, Notice, Row, Value } from "../core/result.ts"

/** How many rows are kept of a statement that runs once. */
export const maxKeptRows = 10_000
/** How many notices are kept of it: a trigger can send one for each of a million rows. */
const maxKeptNotices = 1000
/** How many rows of such a statement are read at a time. */
const pageSize = 500

/**
 * Runs a statement once and to its end, and keeps its first rows. The others are read too: only
 * then does the server say how many there were.
 */
export async function runOnce(
  connection: Connection,
  sql: string,
  params: readonly Value[],
  options: RequestOptions,
): Promise<DataSource> {
  const { signal, timeoutMs } = options
  const start = performance.now()
  const notices: Notice[] = []
  const onNotice = (notice: Notice) => {
    if (notices.length < maxKeptNotices) {
      notices.push(notice)
    }
  }
  const portal = await connection.openPortal(sql, params, { signal, timeoutMs, onNotice })
  const rows: Row[] = []
  let truncated = false
  let done = false
  while (!done) {
    const page = await portal.fetch(pageSize, { signal, timeoutMs })
    for (const row of page.rows) {
      if (rows.length < maxKeptRows) {
        rows.push(row)
      } else {
        truncated = true
      }
    }
    done = page.done
  }
  return new KeptRows(sql, portal, notices, rows, truncated, performance.now() - start)
}

/** The rows of a statement that ran once. */
class KeptRows implements DataSource {
  readonly sql: string
  readonly fields: readonly Field[]
  readonly command: string
  readonly notices: readonly Notice[]
  readonly truncated: boolean
  readonly lastDurationMs: number
  /** Null once closed. */
  #rows: readonly Row[] | null

  constructor(
    sql: string,
    portal: Portal,
    notices: readonly Notice[],
    rows: readonly Row[],
    truncated: boolean,
    durationMs: number,
  ) {
    this.sql = sql
    this.fields = portal.fields
    this.command = portal.command ?? ""
    this.notices = notices
    this.truncated = truncated
    this.lastDurationMs = durationMs
    this.#rows = rows
  }

  async fetch(offset: number, limit: number, options: RequestOptions = {}): Promise<RowWindow> {
    checkWindow(offset, limit)
    return { offset, rows: this.#read(options).slice(offset, offset + limit) }
  }

  async estimateCount(options: RequestOptions = {}): Promise<number | null> {
    return this.#read(options).length
  }

  async countRows(options: RequestOptions = {}): Promise<number> {
    return this.#read(options).length
  }

  refresh(update: (row: Row) => Row | null): void {
    this.#rows = this.#rows === null ? null : updatedRows(this.#rows, update)
  }

  async readAll(
    take: (rows: readonly Row[]) => Promise<void>,
    options: RequestOptions = {},
  ): Promise<void> {
    const rows = this.#read(options)
    for (let from = 0; from < rows.length; from += pageSize) {
      await take(rows.slice(from, from + pageSize))
      if (options.signal?.aborted) {
        throw cancelledError()
      }
    }
  }

  async close(): Promise<void> {
    this.#rows = null
  }

  #read(options: RequestOptions): readonly Row[] {
    if (this.#rows === null) {
      throw closedError()
    }
    if (options.signal?.aborted) {
      throw cancelledError()
    }
    return this.#rows
  }
}

function updatedRows(rows: readonly Row[], update: (row: Row) => Row | null): Row[] {
  const kept: Row[] = []
  for (const row of rows) {
    const now = update(row)
    if (now !== null) {
      kept.push(now)
    }
  }
  return kept
}

/** The error of a call to a result that was closed. */
export function closedError(): ConnectionError {
  return new ConnectionError("closed", "This result is closed. Run the statement again.")
}

/** Refuses a window that is not one. Both numbers are written in the SQL. */
export function checkWindow(offset: number, limit: number): void {
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1) {
    throw new RefusedError(
      `Cannot read ${limit} rows from row ${offset}. Ask for whole numbers, and for 1 row or more.`,
    )
  }
}
