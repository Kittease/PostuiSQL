// Reads a CSV file in pieces: once to know what is in it, then again to import its rows, so that they
// are never all in memory.
import {
  type FileReader,
  type FileService,
  RefusedError,
  type Row,
  type RowSource,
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
  const reader = await files.openReader(path)
  if (reader === null) {
    throw new RefusedError(`There is no file ${path}. Check the path, then try again.`)
  }
  const lines = new CsvLines(reader)
  try {
    const first: Row[] = []
    let total = 0
    let uneven: UnevenRow | null = null
    const header = await lines.header()
    for (let rows = await lines.next(); rows !== null; rows = await lines.next()) {
      for (const row of rows.slice(0, kept - first.length)) {
        first.push(row)
      }
      if (uneven === null) {
        const index = findUnevenRow(header, rows)
        if (index >= 0) {
          uneven = { row: total + index + 1, values: rows[index]?.length ?? 0 }
        }
      }
      total += rows.length
    }
    if (total === 0) {
      throw new RefusedError(
        `${path} has no rows to import. It needs a line with the names of the columns, then the rows.`,
      )
    }
    return { header, first, total, uneven }
  } finally {
    await reader.close()
  }
}

/**
 * The rows of a file that was examined, with the values at `positions` only. Reading them rejects
 * when the file is no longer the same, as far as its header, its number of rows and their length
 * tell: what the user agreed to is not what would be written.
 */
export function rowsOfCsv(
  files: FileService,
  path: string,
  { header, total }: CsvFile,
  positions: readonly number[],
): RowSource {
  return {
    open: async () => {
      const reader = await files.openReader(path)
      if (reader === null) {
        throw changed(path)
      }
      const lines = new CsvLines(reader)
      let started = false
      let count = 0
      return {
        next: async () => {
          if (!started) {
            started = true
            if (!isSameRow(await lines.header(), header)) {
              throw changed(path)
            }
          }
          const rows = await lines.next()
          count += rows?.length ?? 0
          if (rows === null ? count !== total : findUnevenRow(header, rows) >= 0) {
            throw changed(path)
          }
          return rows?.map((row): Row => positions.map((position) => row[position] ?? null)) ?? null
        },
        close: () => reader.close(),
      }
    },
  }
}

function changed(path: string): RefusedError {
  return new RefusedError(
    `${path} has changed since its first rows were shown. Nothing was written. Import it again.`,
  )
}

function isSameRow(row: Row, other: Row): boolean {
  return row.length === other.length && row.every((value, index) => value === other[index])
}

/** The lines of a CSV file, as they are read. */
class CsvLines {
  readonly #reader: FileReader
  readonly #parser = new CsvParser()
  /** What was read with the header. */
  #rest: readonly Row[] = []
  #ended = false

  constructor(reader: FileReader) {
    this.#reader = reader
  }

  /** The first line, or an empty one when there is none. Call it once, before `next`. */
  async header(): Promise<Row> {
    const [header = [], ...rest] = (await this.next()) ?? []
    this.#rest = rest
    return header
  }

  /** The next lines, one at least, or null after the last one. */
  async next(): Promise<readonly Row[] | null> {
    let lines = this.#rest
    this.#rest = []
    while (lines.length === 0 && !this.#ended) {
      const text = await this.#reader.read()
      this.#ended = text === null
      lines = text === null ? this.#parser.end() : this.#parser.push(text)
    }
    return lines.length === 0 ? null : lines
  }
}
