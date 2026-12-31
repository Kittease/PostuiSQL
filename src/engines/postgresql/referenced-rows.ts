// Finds the rows a foreign key of PostgreSQL can point to: `src/db/referenced-rows.ts`, with its
// dialect given.
import type { Connection } from "../../core/index.ts"
import * as shared from "../../db/referenced-rows.ts"
import { postgresqlDialect } from "./dialect.ts"

/** `referencedRowsSql` of `src/db`, for a table of PostgreSQL. */
export function referencedRowsSql(reference: shared.Reference): string {
  return shared.referencedRowsSql(reference, postgresqlDialect)
}

/** `findReferencedRows` of `src/db`, for a table of PostgreSQL. */
export function findReferencedRows(
  connection: Connection,
  reference: shared.Reference,
  text: string,
  options: shared.ReferencedRowsOptions = {},
): Promise<readonly shared.ReferencedRow[]> {
  return shared.findReferencedRows(connection, reference, text, postgresqlDialect, options)
}
