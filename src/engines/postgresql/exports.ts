// The writers of `src/io`, for columns that are described by the types of PostgreSQL.
import type { Field, TypeDefinition } from "../../core/index.ts"
import * as csv from "../../io/csv.ts"
import * as json from "../../io/json.ts"
import type * as neutral from "../../io/rows.ts"
import * as sql from "../../io/sql.ts"
import { postgresqlDialect } from "./dialect.ts"
import { literal } from "./literal.ts"
import { createTypeRegistry } from "./types.ts"

const types = createTypeRegistry()

/** A column with the OID of its type, as the server reports it. */
export type Column = {
  name: string
  typeOid: number
  /** The OID of the type of its elements, for an array that only its database knows. */
  elementOid?: number
}

/** A column as every writer takes it. */
export function toColumn({ name, typeOid, elementOid }: Column): neutral.Column {
  const element = elementOid ?? types.elementOid(typeOid)
  return {
    name,
    output: types.output(typeOid),
    elements: element === null ? null : types.output(element),
  }
}

/** The columns of a result, with the elements of the arrays of `definitions`. */
export function resultColumns(
  fields: readonly Field[],
  definitions: readonly TypeDefinition[],
): Column[] {
  const { elementOid } = createTypeRegistry(definitions)
  return fields.map(({ name, typeOid }): Column => {
    const element = elementOid(typeOid)
    return element === null ? { name, typeOid } : { name, typeOid, elementOid: element }
  })
}

/** `csvWriter` of `src/io`. */
export function csvWriter(
  columns: readonly Column[],
  options: csv.CsvWriterOptions = {},
): neutral.RowWriter {
  return csv.csvWriter(
    columns.map(({ name }) => name),
    options,
  )
}

/** `jsonWriter` of `src/io`. */
export function jsonWriter(columns: readonly Column[]): neutral.RowWriter {
  return json.jsonWriter(columns.map(toColumn))
}

/** `jsonLinesWriter` of `src/io`. */
export function jsonLinesWriter(columns: readonly Column[]): neutral.RowWriter {
  return json.jsonLinesWriter(columns.map(toColumn))
}

/** `insertWriter` of `src/io`. */
export function insertWriter(
  columns: readonly sql.InsertColumn[],
  options: sql.InsertWriterOptions,
): neutral.RowWriter {
  return sql.insertWriter(columns, options, postgresqlDialect)
}

/** A value of the type with this OID, as an export writes it in an `INSERT`. */
export function sqlLiteral(value: string | null, typeOid: number): string {
  return literal(value, typeOid, "export")
}
