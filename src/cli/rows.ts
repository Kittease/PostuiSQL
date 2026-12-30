import { csvWriter } from "../io/csv.ts"
import { jsonWriter } from "../io/json.ts"
import type { Column, Row, RowWriter } from "../io/rows.ts"
import { type TableWriterOptions, tableWriter } from "./table.ts"

/** How rows are printed: the values of `--format`. */
export type Format = "table" | "json" | "csv"

/** Prints rows one by one, so a large result never has to fit in memory. */
export type RowPrinter = {
  /** Adds a row: one value per column, in PostgreSQL text format. */
  row: (values: Row) => Promise<void>
  /** Writes what is left. A result without this call is incomplete. */
  end: () => Promise<void>
}

/** How and where a `RowPrinter` prints. */
export type RowPrinterOptions = TableWriterOptions & {
  format: Format
  write: (text: string) => Promise<void>
}

/** Text is written in blocks of about this many characters. */
const blockSize = 64 * 1024

const textOid = 25

/** The type of a column of whole numbers: `bigint`. */
export const integerOid = 20

/** The type of a column whose values are JSON text, such as the list of the columns of a table. */
export const jsonOid = 114

/** Columns of text, for rows that PostuiSQL makes itself. */
export function textColumns(...names: string[]): Column[] {
  return names.map((name) => ({ name, typeOid: textOid }))
}

function writerFor(columns: readonly Column[], options: RowPrinterOptions): RowWriter {
  if (options.format === "json") {
    return jsonWriter(columns)
  }
  return options.format === "csv" ? csvWriter(columns) : tableWriter(columns, options)
}

/** Starts printing a result with these columns. */
export function printRows(columns: readonly Column[], options: RowPrinterOptions): RowPrinter {
  const writer = writerFor(columns, options)
  let pending = writer.begin()
  return {
    row: async (values) => {
      pending += writer.row(values)
      if (pending.length >= blockSize) {
        const text = pending
        pending = ""
        await options.write(text)
      }
    },
    end: async () => {
      const text = pending + writer.end()
      pending = ""
      await options.write(text)
    },
  }
}
