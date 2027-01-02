// Reads a CSV file in pieces: once to know what is in it, then again to import its rows, so that they
// are never all in memory.
import {
  type FileService,
  nextTurn,
  RefusedError,
  type Row,
  type RowReader,
  type RowSource,
  type Value,
} from "../../core/index.ts"
import { findUnevenRow } from "../../db/import-check.ts"
import { CsvParser } from "../../io/csv.ts"

/** What a CSV file has. */
export interface CsvFile {
  readonly header: Row
  /** The first rows, in the order of the file. */
  readonly first: readonly Row[]
  /** How many rows there are, without the header. */
  readonly total: number
  /** The first row that has not as many values as the header, or null. */
  readonly uneven: UnevenRow | null
}

/** A row that has not as many values as the header. */
export interface UnevenRow {
  /** From 1, without the header. */
  readonly row: number
  /** How many values it has. */
  readonly values: number
}

/**
 * Reads a file to its end. Rejects when it is malformed anywhere, and with a `RefusedError` when it
 * does not exist or has no rows.
 *
 * @param kept how many of the first rows to keep.
 */
export async function examineCsv(files: FileService, path: string, kept: number): Promise<CsvFile> {
  const lines = openLines(files, path)
  if (lines === null) {
    throw new RefusedError(`There is no file ${path}. Check the path, then try again.`)
  }
  let header: Row | null = null
  const first: Row[] = []
  let total = 0
  let uneven: UnevenRow | null = null
  try {
    for (let some = lines.next(); some !== null; some = lines.next()) {
      const rows = header === null ? some.slice(1) : some
      header ??= some[0] ?? []
      const index: number = uneven === null ? findUnevenRow(header, rows) : -1
      if (index >= 0) {
        uneven = { row: total + index + 1, values: rows[index]?.length ?? 0 }
      }
      first.push(...rows.slice(0, kept - first.length))
      total += rows.length
      // A long file would otherwise stop the whole program until its end.
      await nextTurn()
    }
  } finally {
    lines.close()
  }
  if (header === null || total === 0) {
    throw new RefusedError(
      `${path} has no rows to import. It needs a line with the names of the columns, then the rows.`,
    )
  }
  return { header, first, total, uneven }
}

/**
 * The rows of a file that was examined, with the values at `positions` only. Reading them throws when
 * the file is no longer the same, as far as its header, its number of rows and their length tell:
 * what the user agreed to is not what would be written.
 */
export function rowsOfCsv(
  files: FileService,
  path: string,
  { header, total }: CsvFile,
  positions: readonly number[],
): RowSource {
  return {
    open: () => {
      const lines = openLines(files, path)
      /** How many lines were read, the header included. */
      let count = 0
      return {
        next: () => {
          const some = lines?.next() ?? null
          const isStart = count === 0
          count += some?.length ?? 0
          const isSame =
            some === null
              ? count === total + 1
              : findUnevenRow(header, some) < 0 && !(isStart && differs(header, some[0]))
          if (!isSame) {
            throw new RefusedError(
              `${path} has changed since its first rows were shown. Nothing was written. Import it again.`,
            )
          }
          return some === null ? null : valuesAt(isStart ? some.slice(1) : some, positions)
        },
        close: () => lines?.close(),
      }
    },
  }
}

/** The values of some rows at some positions, in that order. */
export function valuesAt(rows: readonly Row[], positions: readonly number[]): Row[] {
  // Loops, as scriptc copies the code of a `map` inside another one several times.
  const picked: Row[] = []
  for (const row of rows) {
    const values: Value[] = []
    for (const position of positions) {
      values.push(row[position] ?? null)
    }
    picked.push(values)
  }
  return picked
}

function differs(header: Row, other: Row | undefined): boolean {
  return header.some((name, index) => name !== other?.[index])
}

/** Opens a file to read its lines, the header included, or gives null when it does not exist. */
function openLines(files: FileService, path: string): RowReader | null {
  const reader = files.openReader(path)
  if (reader === null) {
    return null
  }
  const parser = new CsvParser()
  let isOver = false
  return {
    next: () => {
      let lines: readonly Row[] = []
      while (lines.length === 0 && !isOver) {
        const text = reader.read()
        isOver = text === null
        lines = text === null ? parser.end() : parser.push(text)
      }
      return lines.length === 0 ? null : lines
    },
    close: () => reader.close(),
  }
}
