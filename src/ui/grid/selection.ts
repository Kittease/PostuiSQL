// The rows that are selected in a grid, wherever they are in the result.
import type { Row } from "../../core/index.ts"

/** A selected row, as it was last read. */
export interface SelectedRow {
  /** Its place in the result, from 0. */
  readonly index: number
  readonly row: Row
}

/** A row that was selected. Its values are null when it was not loaded and was not read since. */
export interface SelectedPlace {
  readonly index: number
  readonly row: Row | null
}

/** Names a row by its place, for want of a key. It cannot be mistaken for a key, which is a list. */
function placeName(index: number): string {
  return `#${index}`
}

/**
 * A set of rows. A row is known by its primary key, so that it stays selected when rows added or
 * removed before it change its place. It is known by its place while it is not loaded, and when
 * the result has no key.
 */
export class Selection {
  private key: readonly number[]
  /** The selected rows, by their name. */
  private readonly rows = new Map<string, SelectedPlace>()
  /** The names of the selected rows, by their place, for the rows that are not loaded. */
  private readonly names = new Map<number, string>()
  private changes = 0
  private count: number | null = null

  /** @param key where the columns of the primary key are in a row, or nothing without one. */
  constructor(key: readonly number[]) {
    this.key = key
  }

  /** Knows the rows by a key that was not known before. Those that are selected stay so. */
  useKey(key: readonly number[]): void {
    this.key = key
    const places = this.places()
    this.clear()
    for (const { index, row } of places) {
      this.add(index, row ?? undefined)
    }
  }

  /** How many rows are selected. */
  get size(): number {
    return this.rows.size
  }

  /** A number that is another one after each change. */
  get version(): number {
    return this.changes
  }

  /** What a row is known by: rows with the same name are one row. */
  nameOf(index: number, row: Row): string {
    if (this.key.length === 0) {
      return placeName(index)
    }
    const values = this.key.map((position) => row[position] ?? null)
    // An outer join gives a row without a key.
    return values.includes(null) ? placeName(index) : JSON.stringify(values)
  }

  /** Whether a row is selected. Pass no values when it is not loaded. */
  has(index: number, row: Row | undefined): boolean {
    return row === undefined ? this.names.has(index) : this.rows.has(this.nameOf(index, row))
  }

  /** Selects a row. */
  add(index: number, row: Row | undefined): void {
    if (row !== undefined) {
      this.set(this.nameOf(index, row), index, row)
    } else if (!this.names.has(index)) {
      this.set(placeName(index), index, null)
    }
  }

  /** Takes a row out of the selection. */
  remove(index: number, row: Row | undefined): void {
    const name = row === undefined ? this.names.get(index) : this.nameOf(index, row)
    if (name !== undefined) {
      this.drop(name)
    }
  }

  /** Selects nothing. */
  clear(): void {
    this.rows.clear()
    this.names.clear()
    this.changes++
  }

  /**
   * Takes note of rows that were read, from `offset` on: those that were selected by their place
   * are known by their key from now on, and those that moved are at their new place.
   */
  learn(offset: number, rows: readonly Row[]): void {
    if (this.rows.size === 0) {
      return
    }
    for (const [position, row] of rows.entries()) {
      const index = offset + position
      const name = this.nameOf(index, row)
      const place = placeName(index)
      const selected = this.rows.has(name) || this.rows.has(place)
      if (name !== place) {
        this.drop(place)
      }
      // The row that was here, if it was selected, is now somewhere else.
      this.names.delete(index)
      if (selected) {
        this.set(name, index, row)
      }
    }
  }

  /**
   * Takes note of how many rows there are, or null while it is not known. Places after the last
   * row are no longer selected.
   */
  trim(count: number | null): void {
    if (count === this.count) {
      return
    }
    this.count = count
    if (count === null) {
      return
    }
    for (const [name, { index }] of [...this.rows]) {
      if (index >= count && name === placeName(index)) {
        this.drop(name)
      }
    }
  }

  /** How many of the selected rows are from `first` to before `end`. */
  countIn(first: number, end: number): number {
    let count = 0
    for (const { index } of this.rows.values()) {
      if (index >= first && index < end) {
        count++
      }
    }
    return count
  }

  /** Every selected row, in the order they were selected. */
  places(): SelectedPlace[] {
    return [...this.rows.values()]
  }

  private set(name: string, index: number, row: Row | null): void {
    const before = this.rows.get(name)
    if (before !== undefined) {
      this.forget(name, before.index)
    }
    this.rows.set(name, { index, row })
    this.names.set(index, name)
    this.changes++
  }

  private drop(name: string): void {
    const place = this.rows.get(name)
    if (place !== undefined) {
      this.forget(name, place.index)
      this.rows.delete(name)
      this.changes++
    }
  }

  /** Forgets the place of a row, unless another one took it. */
  private forget(name: string, index: number): void {
    if (this.names.get(index) === name) {
      this.names.delete(index)
    }
  }
}
