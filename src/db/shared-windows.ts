// The windows of a result that is read again for each of them: those that are kept, and those on their
// way, which the calls for the same rows share.
import type { RequestOptions } from "../core/connection.ts"
import type { RowWindow } from "../core/datasource.ts"
import { cancelledError } from "../core/errors.ts"
import type { Row } from "../core/result.ts"
import { orAborted } from "../core/turns.ts"
import { rowsOf, type WindowCache } from "./window-cache.ts"

/** Asks the server for a window. Aborting `stop` says that nobody wants it any more. */
export type ReadWindow = (
  offset: number,
  limit: number,
  stop: AbortController,
  timeoutMs: number | undefined,
) => Promise<readonly Row[]>

/** A window that was asked to the server. */
class PendingWindow {
  readonly offset: number
  readonly limit: number
  readonly stop: AbortController
  readonly rows: Promise<readonly Row[]>
  /** How many calls wait for it. */
  waiting = 0

  constructor(offset: number, limit: number, stop: AbortController, rows: Promise<readonly Row[]>) {
    this.offset = offset
    this.limit = limit
    this.stop = stop
    this.rows = rows
  }
}

/** Gives the windows of a result, and asks for those that are not in the cache. */
export class SharedWindows {
  readonly #cache: WindowCache
  readonly #read: ReadWindow
  /** By a number of ours. */
  readonly #pending = new Map<number, PendingWindow>()
  #lastPending = 0
  #total: number | null = null
  #closed = false

  constructor(cache: WindowCache, read: ReadWindow) {
    this.#cache = cache
    this.#read = read
  }

  /** The count of rows, once the end was seen or the rows were counted. */
  get total(): number | null {
    return this.#total
  }

  /** Remembers the count of rows. */
  setTotal(total: number): void {
    this.#total = total
  }

  /** As `DataSource.fetch` describes, for a window that `checkWindow` accepts. */
  async fetch(offset: number, limit: number, options: RequestOptions): Promise<RowWindow> {
    const { signal, timeoutMs } = options
    if (signal?.aborted) {
      throw cancelledError()
    }
    const cached = this.#cache.find(offset, limit)
    if (cached !== null) {
      return { offset, rows: cached }
    }
    const id = this.#findPending(offset, limit) ?? this.#load(offset, limit, timeoutMs)
    const pending = this.#pending.get(id)
    if (pending === undefined) {
      throw new Error("A window that was just asked for is not there.")
    }
    pending.waiting++
    try {
      const rows = await orAborted(pending.rows, signal)
      const window = { offset: pending.offset, limit: pending.limit, rows }
      return { offset, rows: rowsOf(window, offset, limit) }
    } finally {
      pending.waiting--
      if (pending.waiting === 0) {
        // Nobody wants it any more. This does nothing when it is over.
        this.#pending.delete(id)
        pending.stop.abort()
      }
    }
  }

  /** Keeps the rows found when `limit` of them were asked from `offset`. */
  keep(offset: number, limit: number, rows: readonly Row[]): void {
    if (this.#closed) {
      return
    }
    this.#cache.add({ offset, limit, rows })
    if (rows.length < limit && (rows.length > 0 || offset === 0)) {
      this.#total = offset + rows.length
    }
  }

  /**
   * Forgets the rows and their count, since some were written. What is on its way comes after the
   * writing, as a connection runs one request at a time.
   */
  forget(): void {
    this.#cache.clear()
    this.#total = null
  }

  /** Forgets the rows, and keeps none any more. */
  close(): void {
    this.#closed = true
    this.#cache.clear()
  }

  /** The number of a window on its way that has all these rows. */
  #findPending(offset: number, limit: number): number | undefined {
    for (const [id, pending] of this.#pending) {
      if (offset >= pending.offset && offset + limit <= pending.offset + pending.limit) {
        return id
      }
    }
    return undefined
  }

  /** Asks the server for a window, and returns its number. */
  #load(offset: number, limit: number, timeoutMs: number | undefined): number {
    this.#lastPending++
    const id = this.#lastPending
    const stop = new AbortController()
    const load = async () => {
      try {
        const rows = await this.#read(offset, limit, stop, timeoutMs)
        this.keep(offset, limit, rows)
        return rows
      } finally {
        this.#pending.delete(id)
      }
    }
    this.#pending.set(id, new PendingWindow(offset, limit, stop, load()))
    return id
  }
}
