// The rows of a result that are in memory, and the requests for those that are not.
import type { DataSource, Row } from "../../core/index.ts"

/** Starts work that waits for the source, as `App.run` does: it reports errors, then redraws. */
export type RunEffect = (effect: () => Promise<void>) => void

/** Told of the rows that were just read, from `offset` on. */
export type RowsRead = (offset: number, rows: readonly Row[]) => void

/**
 * How the rows are counted without the user asking. The source answers one request at a time, so
 * such a count waits until nothing else is read, and is given up as soon as something is.
 */
export interface BackgroundCount {
  /** Whether the source may be kept busy now. */
  readonly mayCount: () => boolean
  /** Calls back once after a delay, unless the returned function is called before. */
  readonly after: (delayMs: number, callback: () => void) => () => void
}

/** How long nothing is read before the rows are counted, so that scrolling does not start it. */
export const countDelayMs = 300

/** The longest such a count takes: the server has better to do. `G` counts without a limit. */
const countLimitMs = 10_000

/** How many rows are kept, besides those on the screen and around them. */
const keptRows = 10_000

interface WindowRequest {
  readonly id: number
  readonly controller: AbortController
}

/** Rows that were read together, with what the search found in them. */
export class LoadedWindow {
  /** The index of the first row in the result. */
  readonly offset: number
  readonly rows: readonly Row[]
  /** How many of the rows were searched. */
  tested = 0
  /** The cells that match, in the order they are read. See `RowSearch` for the numbers. */
  matches: number[] = []

  constructor(offset: number, rows: readonly Row[]) {
    this.offset = offset
    this.rows = rows
  }
}

/**
 * Reads a source by windows of a fixed size, those on the screen first. It only asks for what is
 * on the screen and a page around it, and cancels what was scrolled past.
 */
export class LoadedRows {
  private readonly source: DataSource
  private readonly run: RunEffect
  private readonly windowSize: number
  private readonly onReceive: RowsRead
  private readonly background: BackgroundCount | null
  /** The windows read, by their number from 0. */
  private readonly windows = new Map<number, LoadedWindow>()
  private readonly requests = new Map<number, WindowRequest>()
  /** The windows that could not be read. They wait for `retry`, or each frame would ask again. */
  private readonly failed = new Set<number>()
  private lastRequest = 0
  /** The windows on the screen and around it when it was last drawn. */
  private near: readonly number[] = []
  private known: number | null = null
  /** A row from which there is nothing, while the exact count is not known. */
  private emptyFrom: number | null = null
  private counting: AbortController | null = null
  private countFailed = false
  /** Whether nobody asked for the count that runs. */
  private countsAlone = false
  /** Gives up waiting to count, or null when nothing waits. */
  private stopWaiting: (() => void) | null = null
  private backgroundFailed = false
  private guess: number | null = null
  private guessAsked = false
  /** The end of the farthest rows that were read. */
  private seen = 0
  /** How many windows `read` waits for. */
  private reading = 0
  private closed = false
  private changes = 0

  /**
   * `onReceive` is called after each window that was read, be it kept or not. Without `background`,
   * the rows are only counted when something needs it.
   */
  constructor(
    source: DataSource,
    run: RunEffect,
    windowSize: number,
    onReceive: RowsRead = () => {},
    background: BackgroundCount | null = null,
  ) {
    this.source = source
    this.run = run
    this.onReceive = onReceive
    this.background = background
    this.windowSize = Math.max(1, Math.floor(windowSize))
  }

  /** How many rows the result has, or null until its end was read or counted. */
  get count(): number | null {
    return this.known
  }

  /** About how many rows there are, or null when the count is known or nothing tells. */
  get estimate(): number | null {
    // More rows were read than that: it is wrong.
    return this.known !== null || this.guess === null || this.guess <= this.seen ? null : this.guess
  }

  /** Whether the rows are being counted because something needs it. */
  get isCounting(): boolean {
    return this.counting !== null && !this.countsAlone
  }

  /** Whether `close` was called. */
  get isClosed(): boolean {
    return this.closed
  }

  /** A number that is another one each time rows were loaded or forgotten. */
  get version(): number {
    return this.changes
  }

  /** A row by its index in the result, or undefined while it is not loaded. */
  at(index: number): Row | undefined {
    const window = this.windowAt(index)
    const position = index - (window?.offset ?? 0)
    return window === undefined || position >= window.rows.length
      ? undefined
      : window.rows[position]
  }

  /** The window in memory around a row, or undefined when it is not loaded. */
  windowAt(index: number): LoadedWindow | undefined {
    return this.windows.get(Math.floor(index / this.windowSize))
  }

  /** The windows in memory, from the first rows to the last. There can be a gap between two. */
  loaded(): LoadedWindow[] {
    return [...this.windows.values()].sort((one, other) => one.offset - other.offset)
  }

  /** The index of the first loaded row that passes a test, or null. It requests nothing. */
  find(matches: (row: Row) => boolean): number | null {
    for (const { offset, rows } of this.loaded()) {
      const position = rows.findIndex(matches)
      if (position >= 0) {
        return offset + position
      }
    }
    return null
  }

  /**
   * Says which rows are on the screen, from `first` to before `end`. Requests those that are
   * missing, or those a page around when none is, and cancels the requests for any other.
   */
  show(first: number, end: number): void {
    if (this.closed) {
      return
    }
    const page = Math.max(1, end - first)
    const visible = this.windowsOf(first, end)
    const around = this.windowsOf(first - page, end + page)
    for (const [number, request] of this.requests) {
      if (!around.includes(number)) {
        this.requests.delete(number)
        request.controller.abort()
      }
    }
    // The rows around wait, because a connection answers one request at a time.
    // Past the end, there is nothing to read until the grid knows where to go back to.
    const ready = visible.length > 0 && visible.every((number) => this.windows.has(number))
    for (const number of ready ? around : visible) {
      if (!this.windows.has(number) && !this.requests.has(number) && !this.failed.has(number)) {
        this.request(number)
      }
    }
    this.near = around
    this.evict()
    if (this.emptyFrom !== null && end > this.emptyFrom && !this.countFailed) {
      const before = this.windowBeforeEnd(this.emptyFrom)
      if (!this.windows.has(before) && !this.requests.has(before)) {
        this.startCount()
      }
    }
    this.askEstimate()
    this.countInBackground()
  }

  /**
   * Reads rows wherever they are, without keeping those that were not in memory. The rows past
   * the end are left out.
   */
  async read(indexes: readonly number[], signal?: AbortSignal): Promise<Map<number, Row>> {
    const wanted = new Map<number, number[]>()
    for (const index of indexes) {
      const number = Math.floor(index / this.windowSize)
      const others = wanted.get(number)
      if (others === undefined) {
        wanted.set(number, [index])
      } else {
        others.push(index)
      }
    }
    const found = new Map<number, Row>()
    for (const [number, inWindow] of wanted) {
      const offset = number * this.windowSize
      let rows = this.windows.get(number)?.rows
      if (rows === undefined) {
        const options = signal === undefined ? {} : { signal }
        this.stopBackgroundCount()
        this.reading++
        try {
          const answer = await this.source.fetch(offset, this.windowSize, options)
          rows = answer.rows
        } finally {
          this.reading--
        }
        this.onReceive(offset, rows)
      }
      for (const index of inWindow) {
        const position = index - offset
        const row = position < rows.length ? rows[position] : undefined
        if (row !== undefined) {
          found.set(index, row)
        }
      }
    }
    return found
  }

  /** Counts the rows, unless the count is known. */
  startCount(): void {
    this.stopBackgroundCount()
    if (this.known !== null || this.counting !== null || this.closed) {
      return
    }
    const controller = new AbortController()
    this.counting = controller
    this.run(async () => {
      try {
        const count = await this.source.countRows({ signal: controller.signal })
        if (!controller.signal.aborted) {
          this.known = count
          this.emptyFrom = null
        }
      } catch (error) {
        if (!controller.signal.aborted) {
          this.countFailed = true
        }
        throw error
      } finally {
        if (!controller.signal.aborted) {
          this.counting = null
        }
      }
    })
  }

  /** Stops the count that something needed: the connection is free again for the rows. */
  stopCount(): void {
    if (!this.countsAlone) {
      this.abortCount()
    }
  }

  /** Stops any count, to leave the connection to something else. */
  stopCounting(): void {
    this.stopBackgroundCount()
    this.stopCount()
  }

  /** Lets what failed be requested again. */
  retry(): void {
    this.failed.clear()
    this.countFailed = false
  }

  /**
   * Forgets every row, for them to be read again after some were written. `update` is the one of
   * `DataSource.refresh`.
   */
  refresh(update: (row: Row) => Row | null): void {
    if (this.closed) {
      return
    }
    this.stopCounting()
    for (const request of this.requests.values()) {
      request.controller.abort()
    }
    this.requests.clear()
    this.retry()
    this.windows.clear()
    this.known = null
    this.emptyFrom = null
    this.backgroundFailed = false
    this.guess = null
    this.guessAsked = false
    this.seen = 0
    this.changes++
    this.source.refresh(update)
  }

  /** Cancels every request and closes the source. */
  close(): void {
    if (this.closed) {
      return
    }
    this.closed = true
    this.stopCounting()
    for (const request of this.requests.values()) {
      request.controller.abort()
    }
    this.requests.clear()
    this.run(() => this.source.close())
  }

  private abortCount(): void {
    const controller = this.counting
    this.counting = null
    this.countsAlone = false
    controller?.abort()
  }

  private stopBackgroundCount(): void {
    this.stopWaiting?.()
    this.stopWaiting = null
    if (this.countsAlone) {
      this.abortCount()
    }
  }

  /** Asks once for the estimate. It is only an indication: a failure is not worth a message. */
  private askEstimate(): void {
    if (this.guessAsked || this.known !== null) {
      return
    }
    this.guessAsked = true
    this.run(async () => {
      try {
        this.guess = await this.source.estimateCount()
      } catch {
        this.guess = null
      }
    })
  }

  /** Counts the rows once nothing has been read for a moment, if that is allowed. */
  private countInBackground(): void {
    const { background } = this
    if (background === null || this.known !== null || this.backgroundFailed) {
      return
    }
    if (!background.mayCount()) {
      this.stopBackgroundCount()
      return
    }
    if (
      this.stopWaiting !== null ||
      this.counting !== null ||
      this.requests.size + this.reading > 0
    ) {
      return
    }
    this.stopWaiting = background.after(countDelayMs, () => {
      this.stopWaiting = null
      if (background.mayCount() && this.known === null && this.counting === null) {
        this.countAlone()
      }
    })
  }

  private countAlone(): void {
    const controller = new AbortController()
    this.counting = controller
    this.countsAlone = true
    this.run(async () => {
      let count: number | null = null
      try {
        const { signal } = controller
        count = await this.source.countRows({ signal, timeoutMs: countLimitMs })
      } catch {
        // The estimate stays. What went wrong is told when the user asks for something.
      }
      if (controller.signal.aborted) {
        return
      }
      this.counting = null
      this.countsAlone = false
      this.backgroundFailed = count === null
      if (count !== null) {
        this.known = count
        this.emptyFrom = null
      }
    })
  }

  /** The numbers of the windows that hold these rows, without those past the end. */
  private windowsOf(first: number, end: number): number[] {
    const limit = Math.min(end, this.known ?? this.emptyFrom ?? end)
    const numbers: number[] = []
    const start = Math.floor(Math.max(0, first) / this.windowSize)
    for (let number = start; number * this.windowSize < limit; number++) {
      numbers.push(number)
    }
    return numbers
  }

  private request(number: number): void {
    this.stopBackgroundCount()
    const id = ++this.lastRequest
    const controller = new AbortController()
    this.requests.set(number, { id, controller })
    // A request that was cancelled may still answer, after another one for the same window.
    const isCurrent = () => this.requests.get(number)?.id === id
    this.run(async () => {
      try {
        const offset = number * this.windowSize
        const { signal } = controller
        const { rows } = await this.source.fetch(offset, this.windowSize, { signal })
        if (isCurrent()) {
          this.requests.delete(number)
          this.receive(number, rows)
          this.evict()
          this.onReceive(offset, rows)
        }
      } catch (error) {
        if (isCurrent()) {
          this.requests.delete(number)
          this.failed.add(number)
        }
        throw error
      }
    })
  }

  private receive(number: number, rows: readonly Row[]): void {
    const offset = number * this.windowSize
    const end = offset + rows.length
    if (rows.length > 0) {
      this.seen = Math.max(this.seen, end)
      this.windows.set(number, new LoadedWindow(offset, rows))
      this.changes++
    }
    if (rows.length === this.windowSize) {
      // Rows may have been added since the end was found.
      if (this.known !== null && end > this.known) {
        this.known = null
      }
      if (this.emptyFrom !== null && end > this.emptyFrom) {
        this.emptyFrom = null
      }
    } else if (rows.length > 0 || offset === 0) {
      this.known = end
      this.emptyFrom = null
    } else if (this.known !== null) {
      // Rows were removed since they were counted.
      this.known = Math.min(this.known, offset)
    } else {
      this.emptyFrom = Math.min(this.emptyFrom ?? offset, offset)
    }
    if (this.emptyFrom !== null && this.windows.has(this.windowBeforeEnd(this.emptyFrom))) {
      // The window before is full: one that is not would have told the count.
      this.known = this.emptyFrom
      this.emptyFrom = null
    }
  }

  /** The number of the window that would hold the last row, if the result ended at `emptyFrom`. */
  private windowBeforeEnd(emptyFrom: number): number {
    return emptyFrom / this.windowSize - 1
  }

  /** Forgets the windows farthest from the screen when there are too many. */
  private evict(): void {
    const around = this.near
    const limit = Math.max(around.length, Math.ceil(keptRows / this.windowSize))
    const middle = ((around[0] ?? 0) + (around[around.length - 1] ?? 0)) / 2
    while (this.windows.size > limit) {
      let farthest = -1
      for (const number of this.windows.keys()) {
        if (farthest < 0 || Math.abs(number - middle) > Math.abs(farthest - middle)) {
          farthest = number
        }
      }
      this.windows.delete(farthest)
      this.changes++
    }
  }
}
