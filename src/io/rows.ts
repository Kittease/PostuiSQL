import type { ValueOutput } from "../core/type-registry.ts"

/**
 * What the serializers need to know about a column. They never see the number of its type, which
 * only its engine understands: `resultColumns` asks the engine, once for each column of a result.
 */
export type Column = {
  name: string
  /** What its values become. */
  output: ValueOutput
  /** What the elements of its values become when they are arrays, or null when they are not. */
  elements: ValueOutput | null
}

/** A column that PostuiSQL makes itself, whose values are not arrays. */
export function ownColumn(name: string, output: ValueOutput): Column {
  return { name, output, elements: null }
}

/** One row in PostgreSQL text format, in column order. `null` is SQL NULL. */
export type Row = readonly (string | null)[]

/**
 * Turns rows into text piece by piece, so that a caller can stream any number of them.
 * The output is `begin()`, then `row()` for each row, then `end()`.
 */
export type RowWriter = {
  begin(): string
  row(values: Row): string
  end(): string
}

/** Serializes rows that are already in memory. */
export function writeAll(writer: RowWriter, rows: readonly Row[]): string {
  let text = writer.begin()
  for (const row of rows) {
    text += writer.row(row)
  }
  return text + writer.end()
}
