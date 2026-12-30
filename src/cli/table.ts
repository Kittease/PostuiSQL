import { truncate, widthOf } from "tui"
import type { Column, Row, RowWriter } from "../io/rows.ts"
import { isNumber } from "../io/types.ts"

/** Options of `tableWriter`. */
export type TableWriterOptions = {
  /** Cut lines to this many columns. Leave it out when no terminal shows them. */
  width?: number | undefined
  /** Draw the heading in bold. */
  color?: boolean
}

/** A table measures this many rows before it prints, so its memory stays bounded. */
const measuredRows = 500

/** Columns are not narrowed below this width to fit the terminal. */
const minimumWidth = 4

const gap = "  "

/** Shows control characters instead of sending them: they could move the cursor or break a line. */
export function visible(text: string): string {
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

/**
 * Writes a table to read on a terminal, with aligned columns and numbers to the right. NULL is
 * `NULL`. The widths come from the first rows, so a wider value further down shifts its own line.
 */
export function tableWriter(
  columns: readonly Column[],
  options: TableWriterOptions = {},
): RowWriter {
  const { width } = options
  const headings = columns.map((column) => visible(column.name))
  let waiting: string[][] = []
  let widths: number[] | undefined

  function line(texts: readonly string[], sizes: readonly number[]): string {
    const padded = columns.map((column, index) => {
      const text = texts[index] ?? ""
      const size = sizes[index] ?? 0
      const shown = width === undefined ? text : truncate(text, size)
      const padding = " ".repeat(Math.max(0, size - widthOf(shown)))
      return isNumber(column.typeOid) ? padding + shown : shown + padding
    })
    const joined = padded.join(gap).trimEnd()
    return width === undefined ? joined : truncate(joined, width)
  }

  /** Decides the widths from the rows seen so far and prints them under the headings. */
  function start(): string {
    const measured = headings.map((heading) => widthOf(heading))
    for (const texts of waiting) {
      for (const [index, text] of texts.entries()) {
        measured[index] = Math.max(measured[index] ?? 0, widthOf(text))
      }
    }
    const sizes = width === undefined ? measured : fit(measured, width)
    const heading = line(headings, sizes)
    const rule = line(
      sizes.map((size) => "-".repeat(size)),
      sizes,
    )
    const lines = [options.color === true ? `\x1b[1m${heading}\x1b[0m` : heading, rule]
    for (const texts of waiting) {
      lines.push(line(texts, sizes))
    }
    widths = sizes
    waiting = []
    return `${lines.join("\n")}\n`
  }

  return {
    begin: () => "",
    row(values: Row) {
      const texts = columns.map((_, index) => {
        const value = values[index] ?? null
        return value === null ? "NULL" : visible(value)
      })
      if (widths !== undefined) {
        return `${line(texts, widths)}\n`
      }
      waiting.push(texts)
      return waiting.length === measuredRows ? start() : ""
    },
    end: () => (widths === undefined ? start() : ""),
  }
}
