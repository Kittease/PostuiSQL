// What writes the rows of a grid as text, to copy them or to save them in a file.
import type { Connection, Field } from "../../core/index.ts"
import { engineOf, typesOf } from "../../engines/index.ts"
import { csvWriter } from "../../io/csv.ts"
import { jsonWriter } from "../../io/json.ts"
import { resultColumns } from "../../io/result-columns.ts"
import type { RowWriter } from "../../io/rows.ts"
import { insertWriter } from "../../io/sql.ts"
import { formatNumber } from "../charts/numbers.ts"
import type { App } from "../panel.ts"
import { insertTarget } from "./insert-target.ts"

/** How rows can be written. */
export type RowFormat = "csv" | "json" | "sql" | "tsv"

/** The fields at these places, such as those of the columns that are not hidden. */
export function fieldsAt(fields: readonly Field[], indexes: readonly number[]): Field[] {
  const found: Field[] = []
  for (const index of indexes) {
    const field = fields.at(index)
    if (field !== undefined) {
      found.push(field)
    }
  }
  return found
}

/**
 * What writes rows with these fields, or why they cannot be written that way.
 *
 * @param from the connection that the rows come from, whose engine knows their types.
 */
export async function writerOf(
  { state, services }: App,
  format: RowFormat,
  fields: readonly Field[],
  from: Connection | null,
): Promise<RowWriter | string> {
  if (format === "json") {
    return from === null
      ? "JSON needs the types of the rows. Connect to a server first."
      : jsonWriter(resultColumns(fields, typesOf(from)))
  }
  if (format !== "sql") {
    const names = fields.map(({ name }) => name)
    return csvWriter(names, format === "tsv" ? { delimiter: "\t" } : {})
  }
  const { connection } = state.session
  if (connection === null) {
    return "SQL needs the table of the rows. Connect to a server first."
  }
  const { relations } = await services.catalog.snapshot(connection)
  const target = insertTarget(fields, relations)
  return target.kind === "none"
    ? target.reason
    : insertWriter(
        target.columns,
        { schema: target.schema, table: target.table },
        engineOf(connection.target).dialect,
      )
}

/** A count with its noun, as in `1,200 rows`. */
export function plural(count: number, noun: string): string {
  return `${formatNumber(count, 0)} ${noun}${count === 1 ? "" : "s"}`
}
