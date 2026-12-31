import type { Row, RowWriter } from "./rows.ts"

/** Options of `csvWriter`. */
export type CsvWriterOptions = {
  /** One character between fields, `,` by default. Use a tab for TSV. */
  delimiter?: string
  /** Whether the first line holds the column names. True by default. */
  header?: boolean
  /** `\n` by default, as in `psql --csv`. RFC 4180 asks for `\r\n`. */
  lineEnding?: "\n" | "\r\n"
  /** Starts with a byte order mark, which Excel needs to read UTF-8. False by default. */
  bom?: boolean
}

/** Options of `CsvParser`. */
export type CsvParserOptions = {
  /** One character between fields, `,` by default. */
  delimiter?: string
}

/** The CSV text is malformed. The message is written for the user. */
export class CsvError extends Error {
  /** Line of the file where the problem is, counted from 1. */
  readonly line: number

  constructor(message: string, line: number) {
    super(message)
    this.name = "CsvError"
    this.line = line
  }
}

function checkDelimiter(delimiter: string): string {
  if (delimiter.length !== 1 || /["\r\n]/.test(delimiter)) {
    throw new Error("The CSV delimiter must be one character, other than a quote or a line break.")
  }
  return delimiter
}

/**
 * Writes CSV that `CsvParser` and `COPY ... CSV` read back unchanged. NULL is an empty field and
 * an empty string is `""`. Values keep the text the server sent, whatever their type.
 *
 * @param names those of the columns.
 */
export function csvWriter(names: readonly string[], options: CsvWriterOptions = {}): RowWriter {
  const delimiter = checkDelimiter(options.delimiter ?? ",")
  const lineEnding = options.lineEnding ?? "\n"

  function field(value: string | null): string {
    if (value === null) {
      return ""
    }
    // Older servers take a bare \. as the end of the data, and a leading BOM would be dropped.
    const quoted =
      value === "" || value === "\\." || value.includes(delimiter) || /["\r\n\uFEFF]/.test(value)
    return quoted ? `"${value.replaceAll('"', '""')}"` : value
  }

  function line(values: Row): string {
    return values.map(field).join(delimiter) + lineEnding
  }

  return {
    begin() {
      const bom = options.bom ? "\uFEFF" : ""
      const heading = names.map((name): string | null => name)
      return options.header === false ? bom : bom + line(heading)
    },
    row: line,
    end: () => "",
  }
}

/**
 * Reads CSV in chunks of any size: `push()` returns the rows completed by a chunk and `end()`
 * the last one. Both throw a `CsvError` on malformed text.
 *
 * - An empty field is NULL and `""` is an empty string.
 * - Lines end with `\n`, `\r\n` or `\r`. A leading byte order mark is ignored.
 * - A blank line is skipped, except after a one-column row, where it is a NULL.
 * - The header is an ordinary row, and rows may have different lengths: the caller checks both.
 *
 * Chunks are decoded text: read a file with an encoding, not as bytes, or a character that
 * spans two chunks is lost.
 */
export class CsvParser {
  readonly #delimiter: string
  // "closing" is just after a quote inside a quoted field: the end of the field, or half of "".
  #state: "start" | "bare" | "quoted" | "closing" = "start"
  #field = ""
  #row: (string | null)[] = []
  #previousWidth = 0
  #line = 1
  #quoteLine = 1
  #empty = true
  #afterReturn = false

  constructor(options: CsvParserOptions = {}) {
    this.#delimiter = checkDelimiter(options.delimiter ?? ",")
  }

  /** Reads the next chunk and returns the rows it completes. */
  push(chunk: string): Row[] {
    const rows: Row[] = []
    let at = 0
    if (this.#empty && chunk !== "") {
      this.#empty = false
      at = chunk.startsWith("\uFEFF") ? 1 : 0
    }
    while (at < chunk.length) {
      if (this.#state === "quoted") {
        at = this.#readQuoted(chunk, at)
        continue
      }
      const char = chunk.charAt(at)
      const afterReturn = this.#afterReturn
      this.#afterReturn = false
      if (char === "\n" && afterReturn) {
        at++
      } else if (char === '"' && this.#state === "closing") {
        this.#field += '"'
        this.#state = "quoted"
        at++
      } else if (char === this.#delimiter) {
        this.#endField()
        at++
      } else if (char === "\n" || char === "\r") {
        this.#endRow(rows)
        this.#line++
        this.#afterReturn = char === "\r"
        at++
      } else if (this.#state === "closing") {
        throw new CsvError(
          `Line ${this.#line} of the CSV has text after a closing quote. Double the quotes inside the value, or check the delimiter.`,
          this.#line,
        )
      } else if (char === '"' && this.#state === "start") {
        this.#state = "quoted"
        this.#quoteLine = this.#line
        at++
      } else {
        at = this.#readBare(chunk, at)
      }
    }
    return rows
  }

  /** Ends the text and returns the last row when no line break follows it. */
  end(): Row[] {
    if (this.#state === "quoted") {
      throw new CsvError(
        `The quote opened on line ${this.#quoteLine} of the CSV is never closed. Close it, or double it if it belongs to the value.`,
        this.#quoteLine,
      )
    }
    const rows: Row[] = []
    if (this.#state !== "start" || this.#row.length > 0) {
      this.#endRow(rows)
    }
    return rows
  }

  #readQuoted(chunk: string, from: number): number {
    const quote = chunk.indexOf('"', from)
    const to = quote === -1 ? chunk.length : quote
    const text = chunk.slice(from, to)
    this.#field += text
    this.#line += text.split("\n").length - 1
    if (quote === -1) {
      return to
    }
    this.#state = "closing"
    return to + 1
  }

  #readBare(chunk: string, from: number): number {
    let to = from
    while (to < chunk.length) {
      const char = chunk.charAt(to)
      if (char === this.#delimiter || char === "\n" || char === "\r") {
        break
      }
      to++
    }
    this.#field += chunk.slice(from, to)
    this.#state = "bare"
    return to
  }

  #endField(): void {
    this.#row.push(this.#state === "start" ? null : this.#field)
    this.#field = ""
    this.#state = "start"
  }

  #endRow(rows: Row[]): void {
    const blank = this.#state === "start" && this.#row.length === 0
    if (blank && this.#previousWidth !== 1) {
      return
    }
    this.#endField()
    this.#previousWidth = this.#row.length
    rows.push(this.#row)
    this.#row = []
  }
}
