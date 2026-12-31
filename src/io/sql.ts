import { quoteIdentifier, quoteLiteral } from "../core/quote.ts"
import type { TypeRegistry, ValueOutput } from "../core/type-registry.ts"
import { isNumber, isNumberText } from "./numbers.ts"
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
 * @param types those of the database that the table is in.
 */
export function insertWriter(
  columns: readonly InsertColumn[],
  options: InsertWriterOptions,
  types: TypeRegistry,
): RowWriter {
  const { schema, table, rowsPerStatement = 500 } = options
  const target = (schema === undefined ? [table] : [schema, table]).map(quoteIdentifier).join(".")
  const names = columns.filter((column) => !column.generated).map(({ name }) => name)
  const overriding = columns.some((column) => column.identityAlways && !column.generated)
    ? " OVERRIDING SYSTEM VALUE"
    : ""
  const head = `INSERT INTO ${target} (${names.map(quoteIdentifier).join(", ")})${overriding} VALUES\n`
  const outputs = columns.map(({ typeOid }) => types.output(typeOid))
  let count = 0

  return {
    begin: () => "",
    row(values) {
      if (names.length === 0) {
        return `INSERT INTO ${target} DEFAULT VALUES;\n`
      }
      const literals: string[] = []
      for (const [index, column] of columns.entries()) {
        if (!column.generated) {
          literals.push(sqlLiteral(values[index] ?? null, outputs[index] ?? "text"))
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

/**
 * Writes a value in PostgreSQL text format as an SQL literal to assign to a column of its type.
 * Numbers and booleans are bare. Any other value is a string, which takes the type of the column.
 */
export function sqlLiteral(value: string | null, output: ValueOutput): string {
  if (value === null) {
    return "NULL"
  }
  if (output === "boolean") {
    return value === "t" || value === "true" ? "true" : "false"
  }
  // A bare -0 is the integer 0, so a float would lose its sign.
  if (isNumber(output) && isNumberText(value) && !/^-[0.]+$/.test(value)) {
    return value
  }
  return quoteLiteral(value)
}
