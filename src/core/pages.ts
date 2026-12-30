// How many rows to ask for at a time, to read any number of them in bounded memory.
import type { Row } from "./result.ts"

/** The rows of the first page. The size of the next ones follows that of their values. */
export const firstPageRows = 10
const largestPage = 10_000
/** A page holds about this many characters. */
const pageCharacters = 1024 * 1024

/** The rows to ask for after a page of `size` rows, so that pages hold about 1 MB of text. */
export function nextPageRows(rows: readonly Row[], size: number): number {
  let characters = 0
  for (const row of rows) {
    for (const value of row) {
      characters += value === null ? 1 : value.length + 1
    }
  }
  const fitting = Math.floor((pageCharacters * rows.length) / Math.max(1, characters))
  // Rows may get wider all of a sudden, so the size grows step by step.
  return Math.max(1, Math.min(fitting, size * 4, largestPage))
}
