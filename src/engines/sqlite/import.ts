// Writes the rows of an import in one transaction. Unlike a server, SQLite is asked row by row, which
// costs nothing here: it says by itself which one it refuses.
import type { Column, Connection, Row, RowImport, Value } from "../../core/index.ts"
import {
  allRows,
  type ImportFailure,
  type ImportOptions,
  type ImportResult,
  InvalidValueError,
  RefusedError,
  type ServerError,
} from "../../core/index.ts"
import { needsValue } from "../../db/import-check.ts"
import { sqliteDialect } from "./dialect.ts"
import { sqliteConnectionOf } from "./service.ts"
import { createTypeRegistry } from "./types.ts"

/**
 * Adds rows to a table in one transaction, as `DataService.importRows` describes.
 *
 * Each value is written as its column keeps it before anything is sent: SQLite takes any text, and
 * would leave `12,5` in a column of numbers without a word.
 */
export async function importRows(
  connection: Connection,
  { relation, columns, rows: given }: RowImport,
  { signal, onProgress }: ImportOptions = {},
): Promise<ImportResult> {
  if (connection.target.readOnly) {
    throw new RefusedError("This profile is read-only. Nothing was imported.")
  }
  if (columns.length === 0) {
    throw new RefusedError("No column of the table would receive a value. Nothing was imported.")
  }
  const rows = allRows(given)
  const encoded: Row[] = []
  const failure = encodeRows(connection, columns, rows, encoded)
  if (failure !== null) {
    return failure
  }
  const table = sqliteDialect.relationName({ schema: relation.schema, name: relation.name })
  const names = columns.map(({ name }) => sqliteDialect.quoteIdentifier(name)).join(", ")
  const values = columns.map((_, index) => sqliteDialect.placeholder(index + 1)).join(", ")
  const result = await sqliteConnectionOf(connection).runForRows(
    `INSERT INTO ${table} (${names}) VALUES (${values})`,
    columns.map(({ typeOid }) => typeOid),
    encoded,
    { signal, onProgress: (done) => onProgress?.({ phase: "writing", rows: done }) },
  )
  if (result.ok) {
    return { ok: true, count: result.count }
  }
  const { failedAt, error } = result
  if (error.problem !== "constraint" && error.problem !== "value") {
    // A locked file or a full disk is not about the rows.
    throw error
  }
  return {
    ok: false,
    // A foreign key that is checked at the end does not say which row it is about.
    firstRow: failedAt === null ? 1 : failedAt + 1,
    lastRow: failedAt === null ? rows.length : failedAt + 1,
    column: columnsOf(error, columns),
    message: /[.!?]$/.test(error.message) ? error.message : `${error.message}.`,
  }
}

/**
 * Adds the rows to `encoded`, with the values as their columns keep them. Returns what is wrong with
 * the first value that cannot be kept, or null.
 */
function encodeRows(
  connection: Connection,
  columns: readonly Column[],
  rows: readonly Row[],
  encoded: Row[],
): ImportFailure | null {
  const registry = createTypeRegistry(connection.types)
  const codecs = columns.map(({ typeOid }) => registry.codec(typeOid))
  for (const [index, row] of rows.entries()) {
    const values: Value[] = []
    for (const [position, { name, nullable }] of columns.entries()) {
      const refused = (message: string): ImportFailure => ({
        ok: false,
        firstRow: index + 1,
        lastRow: index + 1,
        column: name,
        message,
      })
      const value = row[position] ?? null
      if (value === null) {
        if (!nullable) {
          return refused(needsValue)
        }
        values.push(null)
        continue
      }
      try {
        values.push(codecs[position]?.encode(value) ?? value)
      } catch (error) {
        if (error instanceof InvalidValueError) {
          return refused(error.message)
        }
        throw error
      }
    }
    encoded.push(values)
  }
  return null
}

/** The columns that an error is about, separated by commas, when it tells. */
function columnsOf({ column, message }: ServerError, columns: readonly Column[]): string | null {
  if (column !== null) {
    return column
  }
  // `UNIQUE constraint failed: lines.order_id, lines.product_id`, whose names are not quoted.
  const places = /^UNIQUE constraint failed: (.+)$/s.exec(message)?.[1]?.split(", ") ?? []
  const names = places.map((place) => place.slice(place.indexOf(".") + 1))
  const areKnown = names.every((name) => columns.some((one) => one.name === name))
  return names.length > 0 && areKnown ? names.join(", ") : null
}
