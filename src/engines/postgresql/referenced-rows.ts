// Finds the rows a foreign key of PostgreSQL can point to: `src/db/referenced-rows.ts`, with its
// dialect and its types given.
import type { CatalogSnapshot, Connection, RelationRef, TypeDefinition } from "../../core/index.ts"
import * as shared from "../../db/referenced-rows.ts"
import { postgresqlDialect } from "./dialect.ts"
import { createTypeRegistry } from "./types.ts"

/** `referenceOf` of `src/db`, for a table of PostgreSQL. */
export function referenceOf(
  relation: RelationRef,
  column: string,
  catalog: CatalogSnapshot,
  types: readonly TypeDefinition[],
): shared.Reference | null {
  return shared.referenceOf(relation, column, catalog, createTypeRegistry(types))
}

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
