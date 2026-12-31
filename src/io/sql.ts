import type { Dialect } from "../core/dialect.ts"
import type { RowWriter } from "./rows.ts"

/** A column of the table that `insertWriter` writes to. */
export type InsertColumn = {
  name: string
  /** The number of its type, for the engine of the table. */
  typeOid: number
  /** A `GENERATED ... AS (expression)` column: left out, because the server computes it. */
  generated?: boolean
  /** A `GENERATED ALWAYS AS IDENTITY` column: kept, by overriding the generated value. */
  identityAlways?: boolean
}

/** Options of `insertWriter`. */
export type InsertWriterOptions = {
  schema?: string
  table: string
  /** How many rows share one statement, 500 by default. */
  rowsPerStatement?: number
}

/**
 * Writes `INSERT` statements that recreate the rows. NULL is `NULL`.
 *
 * @param dialect that of the database that the table is in.
 */
export function insertWriter(
  columns: readonly InsertColumn[],
  options: InsertWriterOptions,
  dialect: Dialect,
): RowWriter {
  const { schema, table, rowsPerStatement = 500 } = options
  const { quoteIdentifier, identityOverride } = dialect
  const target =
    schema === undefined ? quoteIdentifier(table) : dialect.relationName({ schema, name: table })
  const names = columns.filter((column) => !column.generated).map(({ name }) => name)
  const isOverriding =
    identityOverride !== "" && columns.some((column) => column.identityAlways && !column.generated)
  const override = isOverriding ? ` ${identityOverride}` : ""
  const head = `INSERT INTO ${target} (${names.map(quoteIdentifier).join(", ")})${override} VALUES\n`
  let count = 0

  return {
    begin: () => "",
    row(values) {
      if (names.length === 0) {
        return `INSERT INTO ${target} ${dialect.defaultRow};\n`
      }
      const literals: string[] = []
      for (const [index, column] of columns.entries()) {
        if (!column.generated) {
          literals.push(dialect.literal(values[index] ?? null, column.typeOid, "export"))
        }
      }
      const starts = count % rowsPerStatement === 0
      const before = count === 0 ? "" : starts ? ";\n" : ",\n"
      count++
      return `${before}${starts ? head : ""}  (${literals.join(", ")})`
    },
    end: () => (count === 0 ? "" : ";\n"),
  }
}
