/** What the serializers need to know about a result column. */
export type Column = {
  name: string
  /** OID of the type, as the server reports it (the base type for a domain). */
  typeOid: number
  /** OID of the element type, for an array of a catalog type such as an enum. */
  elementOid?: number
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
