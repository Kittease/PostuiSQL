import type { Row } from "../core/result.ts"

/** The rows found when `limit` of them were asked from `offset`. */
export interface LoadedWindow {
  readonly offset: number
  readonly limit: number
  /** Fewer than `limit` when the result ends there. */
  readonly rows: readonly Row[]
}

/** How much a cache keeps. */
export interface CacheLimits {
  readonly rows: number
  /** The length of all the values together, for tables with large documents. */
  readonly characters: number
}

/** The limits of the cache of a result. */
export const defaultCacheLimits: CacheLimits = { rows: 5000, characters: 16_000_000 }

/** Keeps the windows used last, and drops the others. */
export class WindowCache {
  readonly #limits: CacheLimits
  /** The one used last is at the end. */
  #windows: { readonly window: LoadedWindow; readonly characters: number }[] = []

  constructor(limits: CacheLimits = defaultCacheLimits) {
    this.#limits = limits
  }

  /** How many rows are kept. */
  get rows(): number {
    return this.#windows.reduce((sum, { window }) => sum + window.rows.length, 0)
  }

  /** The length of all the values kept. */
  get characters(): number {
    return this.#windows.reduce((sum, { characters }) => sum + characters, 0)
  }

  /** The rows asked for, or null when no window has them all. */
  find(offset: number, limit: number): readonly Row[] | null {
    const index = this.#windows.findIndex(({ window }) => holds(window, offset, limit))
    if (index === -1) {
      return null
    }
    const found = this.#windows[index]
    if (found === undefined) {
      return null
    }
    this.#windows.splice(index, 1)
    this.#windows.push(found)
    return rowsOf(found.window, offset, limit)
  }

  /** Adds a window. It is kept even when it is larger than the limits, but then alone. */
  add(window: LoadedWindow): void {
    const { offset, limit, rows } = window
    let characters = 0
    for (const row of rows) {
      for (const value of row) {
        characters += value?.length ?? 0
      }
    }
    this.#windows = this.#windows.filter((old) => {
      const inside = old.window.offset >= offset && endOf(old.window) <= offset + limit
      return !inside
    })
    this.#windows.push({ window, characters })
    while (
      this.#windows.length > 1 &&
      (this.rows > this.#limits.rows || this.characters > this.#limits.characters)
    ) {
      this.#windows.shift()
    }
  }

  clear(): void {
    this.#windows = []
  }
}

/** The part of a window that was asked for. */
export function rowsOf(window: LoadedWindow, offset: number, limit: number): readonly Row[] {
  const start = offset - window.offset
  return window.rows.slice(start, start + limit)
}

/** Tells whether a window answers for all these rows, those past the end of the result included. */
function holds(window: LoadedWindow, offset: number, limit: number): boolean {
  const complete = window.rows.length < window.limit
  return offset >= window.offset && (complete || offset + limit <= endOf(window))
}

function endOf({ offset, limit }: LoadedWindow): number {
  return offset + limit
}
