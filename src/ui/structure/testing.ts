import type { Relation, RelationDetail } from "../../core/index.ts"
import type { RelationForeignKeys } from "../../db/catalog.ts"
import { postgresqlDialect } from "../../engines/postgresql/dialect.ts"
import * as sections from "./sections.ts"

/** `relationLayout` for a table of PostgreSQL. */
export function relationLayout(
  relation: Relation,
  detail: RelationDetail,
  keys: RelationForeignKeys,
): sections.StructureLayout {
  return sections.relationLayout(relation, detail, keys, postgresqlDialect)
}
