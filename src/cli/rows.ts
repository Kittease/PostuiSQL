import { truncate, widthOf } from "tui"

/** How rows are printed: the values of `--format`. */
export type Format = "table" | "json" | "csv"

/** A value a command can print. Pass numbers that JavaScript would round as text. */
export type OutputValue =
  | string
  | number
  | boolean
  | null
  | readonly OutputValue[]
  | { readonly [key: string]: OutputValue }

/** Prints rows one by one, so a large result never has to fit in memory. */
export type RowWriter = {
  /** Adds a row: one value per column, in the order of the columns. */
  row: (values: readonly OutputValue[]) => Promise<void>
  /** Writes what is left. A result without this call is incomplete. */
  end: () => Promise<void>
}

/** How and where a `RowWriter` prints. */
export type RowOptions = {
  format: Format
  write: (text: string) => Promise<void>
  /** Cut table lines to this many columns. Leave it out when no terminal shows them. */
  width?: number | undefined
  /** Draw the table heading in bold. */
  color?: boolean
}

/** Text is written in blocks of about this many characters. */
const blockSize = 64 * 1024

/** A table measures this many rows before it prints, so its memory stays bounded. */
const measuredRows = 500

/** Columns are not narrowed below this width to fit the terminal. */
const minimumWidth = 4

const gap = "  "

type Encoder = {
  row: (values: readonly OutputValue[]) => string
  end: () => string
}

function plainText(value: OutputValue): string {
  if (typeof value === "string") {
    return value
  }
  return typeof value === "object" ? JSON.stringify(value) : String(value)
}

/** Gives each column its own name, because a JSON object cannot repeat a key. */
function uniqueNames(columns: readonly string[]): string[] {
  const taken = new Set(columns)
  const used = new Set<string>()
  return columns.map((column) => {
    let name = column
    for (let count = 2; used.has(name); count++) {
      const candidate = `${column}_${count}`
      if (!taken.has(candidate)) {
        name = candidate
      }
    }
    used.add(name)
    return name
  })
}

function jsonText(value: OutputValue): string {
  // JSON has no NaN or Infinity, and JSON.stringify would turn them into null.
  return typeof value === "number" && !Number.isFinite(value)
    ? JSON.stringify(String(value))
    : JSON.stringify(value)
}

function jsonEncoder(columns: readonly string[]): Encoder {
  const keys = uniqueNames(columns).map((name) => JSON.stringify(name))
  let start = "["
  return {
    row: (values) => {
      const members = keys.map((key, index) => `${key}:${jsonText(values[index] ?? null)}`)
      const text = `${start}{${members.join(",")}}`
      start = ",\n"
      return text
    },
    end: () => (start === "[" ? "[]\n" : "]\n"),
  }
}

/** NULL is an empty field and empty text is `""`, as in PostgreSQL's own CSV. */
function csvField(value: OutputValue): string {
  if (value === null) {
    return ""
  }
  const text = plainText(value)
  return text === "" || /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text
}

function csvEncoder(columns: readonly string[]): Encoder {
  function line(values: readonly OutputValue[]): string {
    return `${columns.map((_, index) => csvField(values[index] ?? null)).join(",")}\n`
  }
  let heading = `${columns.map((column) => csvField(column)).join(",")}\n`
  function takeHeading(): string {
    const text = heading
    heading = ""
    return text
  }
  return { row: (values) => takeHeading() + line(values), end: takeHeading }
}

/** Shows control characters instead of sending them: they could move the cursor or break a line. */
function visible(text: string): string {
  return text.replace(/\p{Cc}/gu, (character) => {
    if (character === "\n") {
      return "\\n"
    }
    if (character === "\t") {
      return "\\t"
    }
    if (character === "\r") {
      return "\\r"
    }
    return `\\x${(character.codePointAt(0) ?? 0).toString(16).padStart(2, "0")}`
  })
}

/** Narrows the widest columns until a line fits in `available`. */
function fit(widths: number[], available: number): number[] {
  const fitted = widths.map((width) => Math.min(width, Math.max(available, minimumWidth)))
  let excess =
    fitted.reduce((sum, width) => sum + width, 0) + gap.length * (fitted.length - 1) - available
  while (excess > 0) {
    const widest = Math.max(...fitted)
    if (widest <= minimumWidth) {
      break
    }
    fitted[fitted.indexOf(widest)] = widest - 1
    excess--
  }
  return fitted
}

function tableEncoder(columns: readonly string[], options: RowOptions): Encoder {
  const { width } = options
  const headings = columns.map(visible)
  let waiting: (readonly OutputValue[])[] = []
  let widths: number[] | undefined
  let numeric: boolean[] = []

  function cells(values: readonly OutputValue[]): string[] {
    return columns.map((_, index) => {
      const value = values[index] ?? null
      return value === null ? "NULL" : visible(plainText(value))
    })
  }

  function line(texts: readonly string[], sizes: readonly number[]): string {
    const padded = texts.map((text, index) => {
      const size = sizes[index] ?? 0
      const shown = width === undefined ? text : truncate(text, size)
      const padding = " ".repeat(Math.max(0, size - widthOf(shown)))
      return numeric[index] === true ? padding + shown : shown + padding
    })
    const joined = padded.join(gap).trimEnd()
    return width === undefined ? joined : truncate(joined, width)
  }

  /** Decides the widths from the rows seen so far and prints them under the headings. */
  function start(): string {
    const measured = headings.map(widthOf)
    const rows = waiting.map(cells)
    for (const row of rows) {
      for (const [index, text] of row.entries()) {
        measured[index] = Math.max(measured[index] ?? 0, widthOf(text))
      }
    }
    numeric = columns.map(
      (_, index) =>
        waiting.some((row) => typeof row[index] === "number") &&
        waiting.every((row) => typeof row[index] === "number" || (row[index] ?? null) === null),
    )
    const sizes = width === undefined ? measured : fit(measured, width)
    widths = sizes
    waiting = []
    const heading = line(headings, sizes)
    const rule = line(
      sizes.map((size) => "-".repeat(size)),
      sizes,
    )
    const lines = [options.color === true ? `\x1b[1m${heading}\x1b[0m` : heading, rule]
    for (const row of rows) {
      lines.push(line(row, sizes))
    }
    return `${lines.join("\n")}\n`
  }

  return {
    row: (values) => {
      if (widths !== undefined) {
        return `${line(cells(values), widths)}\n`
      }
      waiting.push(values)
      return waiting.length === measuredRows ? start() : ""
    },
    end: () => (widths === undefined ? start() : ""),
  }
}

/** Creates the writer of a result with these columns. */
export function createRowWriter(columns: readonly string[], options: RowOptions): RowWriter {
  let encoder: Encoder
  if (options.format === "json") {
    encoder = jsonEncoder(columns)
  } else if (options.format === "csv") {
    encoder = csvEncoder(columns)
  } else {
    encoder = tableEncoder(columns, options)
  }
  let pending = ""
  return {
    row: async (values) => {
      pending += encoder.row(values)
      if (pending.length >= blockSize) {
        const text = pending
        pending = ""
        await options.write(text)
      }
    },
    end: async () => {
      const text = pending + encoder.end()
      pending = ""
      await options.write(text)
    },
  }
}
