// The search in the rows in memory: which cells match, in the order they are read. What was found
// is kept with each window of rows, so that it is forgotten with them.
import { findMatch } from "tui"
import type { Value } from "../../core/index.ts"
import type { GridColumn } from "./columns.ts"
import type { LoadedRows, LoadedWindow, RunEffect } from "./rows.ts"

/** A cell of the result, by its row and column from 0. */
export interface CellPlace {
  readonly row: number
  readonly column: number
}

/**
 * How much is searched before the screen is drawn again, in characters. 10,000 rows of 10 short
 * columns take one turn of a few milliseconds. A limit in time would make the screens of the tests
 * depend on the machine.
 */
const turnCharacters = 4_000_000

/** What a cell costs besides its characters. */
const cellCharacters = 16

/** How many of these sorted numbers are less than `limit`. */
function countBelow(numbers: readonly number[], limit: number): number {
  let low = 0
  let high = numbers.length
  while (low < high) {
    const middle = (low + high) >> 1
    if ((numbers[middle] ?? limit) < limit) {
      low = middle + 1
    } else {
      high = middle
    }
  }
  return low
}

/** What the search reads in a value: the text the server sent, or the word of a boolean. */
function searchedText(value: Value, { kind }: GridColumn): Value {
  return kind !== "boolean" ? value : value === "t" ? "true" : value === "f" ? "false" : value
}

/**
 * Finds a text in the values of the rows in memory. The case of the text only matters when it has
 * a capital letter. NULL never matches. Cells are numbered row by row, from 0.
 */
export class RowSearch {
  private readonly rows: LoadedRows
  private readonly columns: readonly GridColumn[]
  private readonly run: RunEffect
  private readonly onProgress: () => void
  private readonly isHidden: (column: number) => boolean
  private text = ""
  /** Where the search started: the rows after it are searched first. */
  private from = 0
  /** Whether the next turn waits for the screen to be drawn. */
  private waiting = false

  /**
   * `onProgress` is called after each turn that is not run by `start`. The columns for which
   * `isHidden` says so are not searched: call `start` again when it changes.
   */
  constructor(
    rows: LoadedRows,
    columns: readonly GridColumn[],
    run: RunEffect,
    onProgress: () => void,
    isHidden: (column: number) => boolean = () => false,
  ) {
    this.rows = rows
    this.columns = columns
    this.run = run
    this.onProgress = onProgress
    this.isHidden = isHidden
  }

  /** What is looked for, or an empty string. */
  get pattern(): string {
    return this.text
  }

  /** Whether every row in memory was searched. */
  get isDone(): boolean {
    return this.text === "" || this.rows.loaded().every((window) => !this.isLeft(window))
  }

  /** How many cells match so far. */
  get count(): number {
    return this.rows.loaded().reduce((sum, { matches }) => sum + matches.length, 0)
  }

  /** Looks for another text, from a cell on. What takes more than a turn continues by itself. */
  start(pattern: string, from: CellPlace): void {
    this.text = pattern
    this.from = this.numberOf(from)
    for (const window of this.rows.loaded()) {
      window.tested = 0
      window.matches = []
    }
    this.takeTurn()
  }

  /** Searches the rows that were not yet, such as those just read, by turns. */
  resume(): void {
    this.takeTurn()
    this.onProgress()
  }

  /** Searches at once all that is left. */
  finish(): void {
    this.search(Number.POSITIVE_INFINITY)
  }

  /** Whether a cell matches. */
  includes(row: number, column: number): boolean {
    const number = this.numberOf({ row, column })
    const matches = this.rows.windowAt(row)?.matches ?? []
    const at = countBelow(matches, number)
    return at < matches.length && matches[at] === number
  }

  /** The place of a cell among the matches, from 1, or null when it is not one. */
  positionOf(cell: CellPlace): number | null {
    return this.includes(cell.row, cell.column) ? this.countBefore(this.numberOf(cell)) + 1 : null
  }

  /**
   * The first match from the start of the search on, around the end of the rows. Null while it is
   * not known, or when there is none.
   */
  first(): CellPlace | null {
    for (const window of this.inOrder()) {
      // The matches before the start come last, after those of every other window.
      const match = window.matches[countBelow(window.matches, this.startIn(window))]
      if (match !== undefined) {
        return this.placeOf(match)
      }
      if (this.isLeft(window)) {
        return null
      }
    }
    const match = this.at(0)
    return match === undefined ? null : this.placeOf(match)
  }

  /**
   * The match that is `count` matches after a cell, or before it when `count` is negative, around
   * the ends of the rows in memory. Null when nothing matches.
   */
  next(cell: CellPlace, count: number): CellPlace | null {
    this.finish()
    const total = this.count
    if (total === 0) {
      return null
    }
    const number = this.numberOf(cell)
    const wanted =
      count > 0 ? this.countBefore(number + 1) + count - 1 : this.countBefore(number) + count
    const match = this.at(((wanted % total) + total) % total)
    return match === undefined ? null : this.placeOf(match)
  }

  private numberOf({ row, column }: CellPlace): number {
    return row * this.columns.length + column
  }

  private placeOf(number: number): CellPlace {
    const row = Math.floor(number / this.columns.length)
    return { row, column: number - row * this.columns.length }
  }

  private isLeft(window: LoadedWindow): boolean {
    return window.tested < window.rows.length
  }

  /** The match at an index from 0, among all of them. */
  private at(index: number): number | undefined {
    let left = index
    for (const { matches } of this.rows.loaded()) {
      if (left < matches.length) {
        return matches[left]
      }
      left -= matches.length
    }
    return undefined
  }

  /** How many matches are before the cell with that number. */
  private countBefore(number: number): number {
    let before = 0
    for (const { matches } of this.rows.loaded()) {
      before += countBelow(matches, number)
    }
    return before
  }

  /** The number from which the matches of a window count as after the start. */
  private startIn({ offset, rows }: LoadedWindow): number {
    return this.from < (offset + rows.length) * this.columns.length ? this.from : 0
  }

  /** The windows from the one where the search started, then those before it. */
  private inOrder(): LoadedWindow[] {
    const windows = this.rows.loaded()
    const isAfter = ({ offset, rows }: LoadedWindow) =>
      (offset + rows.length) * this.columns.length > this.from
    return [...windows.filter(isAfter), ...windows.filter((window) => !isAfter(window))]
  }

  private takeTurn(): void {
    this.search(turnCharacters)
    if (this.waiting || this.isDone) {
      return
    }
    this.waiting = true
    this.run(async () => {
      // Lets the screen be drawn and the keys be read.
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 0)
      })
      this.waiting = false
      this.resume()
    })
  }

  /** Searches rows until about that many characters were read. */
  private search(characters: number): void {
    const { text, columns } = this
    if (text === "") {
      return
    }
    const hidden = columns.map((_column, index) => this.isHidden(index))
    let left = characters
    for (const window of this.inOrder()) {
      const { offset, rows, matches } = window
      while (window.tested < rows.length) {
        if (left <= 0) {
          return
        }
        const row = rows[window.tested] ?? []
        const first = (offset + window.tested) * columns.length
        for (const [index, column] of columns.entries()) {
          if (hidden[index] === true) {
            continue
          }
          const value = searchedText(row[index] ?? null, column)
          left -= cellCharacters
          if (value !== null) {
            left -= value.length
            if (findMatch(value, text) >= 0) {
              matches.push(first + index)
            }
          }
        }
        window.tested++
      }
    }
  }
}
